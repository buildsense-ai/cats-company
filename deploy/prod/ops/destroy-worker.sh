#!/usr/bin/env bash
# destroy-worker.sh — 云托管虚拟员工销毁（B4-1c）
#
# 按实例名 worker-<tenant> 找到云实例并永久删除，同时清理 key pair
# worker-key-<tenant> 与本地 state 目录。包月实例会先退订，等待进入
# unsubscribed，再调用 DestroyEcsInstance。fail-closed：删除失败聚合报告。
#
# 用法：
#   destroy-worker.sh --name <tenant>
#                     [--expected-expires-at <RFC3339|none>]
#                     [--expected-delete-after <RFC3339>] [--dry-run]
#
# --expected-expires-at / --expected-delete-after：platform/destroy.sh 把 sweeper
# 当时读到的 DB 快照透传给后端（packed 路径在租户锁内复核，对不上返回 skipped）。
# --guard-paid-through requires both deadlines and rechecks ECS before writes.
# Without this flag manual cleanup keeps its original behavior.
#
# 幂等：实例/key pair 不存在按"已清理"处理（exit 0）。
# 退出码：0=已清理 / 1=失败（fail-closed，聚合报告）/ 2=用法错误 /
#         3=awaiting-provider-recycle（实例已过期、超出退订窗口，
#           天翼云将在保留期后自动删除回收；平台保持待删除并按小时重试，
#           实例消失后重试即自然完成，无需人工干预）
#
# 依赖：ctyun-cli + jq + timeout
# 凭据：CTYUN_AK/CTYUN_SK（ctyun-cli 环境变量或 ~/.ctyun-cli.yaml）
# 云环境：CTYUN_WORKER_REGION_ID / _PROJECT_ID
set -Eeuo pipefail

NAME=""
DRY_RUN=0
EXPECTED_AT=""
EXPECTED_DUE=""
GUARD=0

usage() {
  sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'
}

# 期限只做格式校验：非法值 fail-closed（exit 2），合法值原样接受（见文件头说明）。
normalize_expected_deadline() { # <value> <label>
  local v="$1" label="$2" lower
  [ -n "$v" ] || return 0
  lower="$(printf '%s' "$v" | tr '[:upper:]' '[:lower:]')"
  case "$lower" in
    none|permanent|never) echo "none"; return 0 ;;
  esac
  if ! [[ "$v" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt\ ][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?([Zz]|[+-][0-9]{2}:[0-9]{2})$ || "$v" =~ ^[0-9]+$ ]]; then
    echo "error: $label is not a valid timestamp: $v" >&2
    return 1
  fi
  echo "$v"
}

while (($#)); do
  case "$1" in
    --name) NAME="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --guard-paid-through) GUARD=1; shift ;;
    --expected-expires-at) EXPECTED_AT="${2:-}"; shift 2 ;;
    --expected-delete-after) EXPECTED_DUE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

EXPECTED_AT="$(normalize_expected_deadline "$EXPECTED_AT" "--expected-expires-at")" || exit 2
EXPECTED_DUE="$(normalize_expected_deadline "$EXPECTED_DUE" "--expected-delete-after")" || exit 2
if (( GUARD )); then
  source "$(dirname "${BASH_SOURCE[0]}")/worker-provider-guard.sh"
  EXPECTED_AT="$(worker_timestamp "$EXPECTED_AT")" || exit 2
  EXPECTED_DUE="$(worker_timestamp "$EXPECTED_DUE")" || exit 2
  now="$(date -u '+%FT%T.%NZ')"
  if [[ "$EXPECTED_AT" > "$EXPECTED_DUE" || "$EXPECTED_DUE" > "$now" ]]; then
    echo 'error: inconsistent or not yet due deletion deadlines' >&2; exit 1
  fi
fi

# 共享集群租户（packed_shared）不属于 ECS 路径。平台按集群登记表
# （packed/packed-tenants.txt）决定走 packed 还是回退到这里；登记表漂移时共享租户就
# 会被送进来。这类快照本来就没有 ECS 的 region 字段，走 worker_profile_load 的校验会
# 直接 exit 2，平台于是每小时重试一条永远不可能成功的删除。ECS 侧没有任何属于它的
# 实例，按“已清理”收尾，并留一条 warning 把问题交回路由层。
_snapshot_profile_precheck() {
  local state_dir raw
  command -v jq >/dev/null 2>&1 || return 0
  state_dir="${CTYUN_WORKER_STATE_DIR:-/var/lib/catsco-worker/${NAME}}"
  [[ -z "${CTYUN_WORKER_STATE_ROOT:-}" ]] || state_dir="${CTYUN_WORKER_STATE_ROOT%/}/${NAME}"
  raw="${CATSCO_WORKER_DEPLOYMENT_JSON:-}"
  if [[ -z "$raw" && -f "$state_dir/deployment.json" && ! -L "$state_dir/deployment.json" ]]; then
    raw="$(cat "$state_dir/deployment.json" 2>/dev/null || true)"
  fi
  [[ -n "$raw" ]] || return 0
  [[ "$(jq -r '.profile // empty' <<<"$raw" 2>/dev/null || true)" == packed_shared ]] || return 0
  (( GUARD == 0 )) || exit 1
  echo "warning: ${NAME} is packed_shared; the ECS destroy path owns no such instance — reporting not-found (platform routing by packed-tenants.txt drifted)" >&2
  echo "{\"status\":\"not-found\",\"instance_name\":\"worker-${NAME}\"}"
  exit 0
}
_snapshot_profile_precheck

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/worker-deployment-profile.sh"
worker_profile_load "$NAME"

REGION_ID="${CTYUN_WORKER_REGION_ID:-}"
PROJECT_ID="${CTYUN_WORKER_PROJECT_ID:-0}"

# --- 校验 ---
if [[ -z "$NAME" ]]; then
  echo "error: --name is required" >&2
  usage >&2
  exit 2
fi
if [[ ! "$NAME" =~ ^[a-z0-9][a-z0-9_-]{1,63}$ ]]; then
  echo "error: --name must match ^[a-z0-9][a-z0-9_-]{1,63}\$" >&2
  exit 2
fi
for cmd in ctyun-cli jq timeout; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "error: missing required command: $cmd" >&2; exit 2; }
done
[[ -n "$REGION_ID" ]] || { echo "error: CTYUN_WORKER_REGION_ID is required" >&2; exit 2; }

INSTANCE_NAME="worker-${NAME}"
KEYPAIR_NAME="worker-key-${NAME}"
if [[ -n "${CTYUN_WORKER_STATE_ROOT:-}" ]]; then
  STATE_DIR="${CTYUN_WORKER_STATE_ROOT%/}/${NAME}"
else
  STATE_DIR="${CTYUN_WORKER_STATE_DIR:-/var/lib/catsco-worker/${NAME}}"
fi
OPS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACT_ROUTE_SCRIPT="${CATSCO_ARTIFACT_GATEWAY_ROUTE_SCRIPT:-$OPS_DIR/artifact-gateway-route.sh}"
ARTIFACT_SYNC_SCRIPT="${CATSCO_ARTIFACT_GATEWAY_SYNC_SCRIPT:-$OPS_DIR/sync-artifact-gateway-routes.sh}"
ARTIFACT_ROUTE_CLEANUP_DIR="${CATSCO_ARTIFACT_ROUTE_CLEANUP_DIR:-$(dirname "$STATE_DIR")/.artifact-route-cleanup}"
BOT_UID="$(sed -n 's/^CATSCO_BOT_UID=//p' "$STATE_DIR/inject.env" 2>/dev/null | tail -n1 || true)"

# --- 工具 ---
ctyun() {
  local raw status
  raw="$(timeout -s TERM -k 15 120s ctyun-cli "$@" --output json 2>&1)" || {
    echo "error: ctyun-cli failed: $*" >&2
    echo "$raw" >&2
    return 1
  }
  status="$(jq -r '.statusCode // empty' <<<"$raw")"
  if [[ "$status" != "800" ]]; then
    echo "error: Tianyi Cloud API failed: $(jq -r '.errorCode // ""' <<<"$raw") $(jq -r '.message // ""' <<<"$raw")" >&2
    return 1
  fi
  printf '%s' "$raw"
}

# Provider delete APIs can return a transient error after accepting the
# request. Reuse the same client token across retries so an accepted request
# remains idempotent and we do not issue duplicate destructive operations.
ctyun_retry() {
  local attempts="$1" delay_seconds="$2" attempt
  shift 2
  for ((attempt = 1; attempt <= attempts; attempt++)); do
    guard_paid_through unsubscribed || return 1
    if ctyun "$@"; then
      return 0
    fi
    if ((attempt < attempts)); then
      sleep "$delay_seconds"
    fi
  done
  return 1
}

guard_paid_through() {
  (( GUARD )) || return 0
  local row expiry
  row="$(worker_lookup "$instance_id")" || return 1
  expiry="$(worker_checked_expiry "$row")" || return 1
  [[ ! "$expiry" > "$EXPECTED_AT" ]] || { echo 'error: provider expiry exceeds snapshot' >&2; return 1; }
  if [[ -n "${1:-}" ]]; then
    jq -e --arg status "$1" '(.instanceStatus // .state | ascii_downcase) == $status' <<<"$row" >/dev/null || return 1
  fi
}

find_instance() {
  if (( GUARD )); then
    worker_lookup "$instance_id" "${2:-}"
    return $?
  fi
  local resp name
  name="$1"
  resp="$(ctyun ecs ListEcsInstances --regionID "$REGION_ID" --projectID "$PROJECT_ID" \
    --instanceName "$name" --pageNo 1 --pageSize 10)"
  jq -r --arg n "$name" '.returnObj.results[]? | select(.instanceName == $n)' <<<"$resp" || true
}

stop_instance() {
  local inst_json="$1" instance_id current status attempt
  instance_id="$(jq -r '.instanceID // ""' <<<"$inst_json")"
  [[ -n "$instance_id" ]] || return 1
  status="$(jq -r '.instanceStatus // .state // ""' <<<"$inst_json" | tr '[:upper:]' '[:lower:]')"
  case "$status" in
    stopped|shutoff|expired|freezing|frozen|unsubscribed|error|bootdiskexpired|nobootdisk) return 0 ;;
  esac
  ctyun ecs StopEcsInstance --regionID "$REGION_ID" --instanceID "$instance_id" --force false >/dev/null 2>&1 \
    || { echo "error: instance stop failed (instance_id=$instance_id)" >&2; return 1; }
  for attempt in $(seq 1 30); do
    sleep 2
    current="$(find_instance "$INSTANCE_NAME")" || return 1
    [[ -n "$current" ]] || return 0
    status="$(jq -r '.instanceStatus // .state // ""' <<<"$current" | tr '[:upper:]' '[:lower:]')"
    case "$status" in
      stopped|shutoff|expired|freezing|frozen|unsubscribed|error|bootdiskexpired|nobootdisk) return 0 ;;
    esac
  done
  echo "error: timed out waiting for instance stop (instance_id=$instance_id)" >&2
  return 1
}

# 可移植 UUID（clientToken）：优先内核文件，其次 uuidgen，最后时间/pid/随机兜底
gen_uuid() {
  if [[ -r /proc/sys/kernel/random/uuid ]]; then
    cat /proc/sys/kernel/random/uuid
  elif command -v uuidgen >/dev/null 2>&1; then
    uuidgen
  else
    printf 'catsco-%s-%s-%s\n' "$$" "$(date +%s)" "${RANDOM}${RANDOM}"
  fi
}

# --- 1. 删实例（不存在则跳过） ---
instance_id=""
instance_status=""
inst="$(find_instance "$INSTANCE_NAME")"
if [[ -n "$inst" ]]; then
  instance_id="$(jq -r '.instanceID // ""' <<<"$inst")"
  if (( GUARD )); then
    initial_expiry="$(worker_timestamp "$(jq -r '.expiredTime // empty' <<<"$inst")")"
    [[ ! "$initial_expiry" > "$EXPECTED_AT" ]] || exit 1
    jq -e '(.instanceStatus // .state | ascii_downcase) | test("^(running|active|stopped|shutoff|expired|freezing|frozen|unsubscribed|error|bootdiskexpired|nobootdisk)$")' <<<"$inst" >/dev/null
  fi
  if [[ $DRY_RUN -eq 1 ]]; then
    guard_paid_through || exit 1
    echo "{\"status\":\"dry-run\",\"instance_name\":\"$INSTANCE_NAME\",\"instance_id\":\"$instance_id\"}"
    exit 0
  fi
  # 包月实例先退订，再永久销毁；按量实例走 DeleteEcsInstance。
  # 这些 API 都需 clientToken 且不接受 --projectID。
  if [[ -n "$instance_id" ]]; then
    instance_status="$(jq -r '.instanceStatus // .state // ""' <<<"$inst" | tr '[:upper:]' '[:lower:]')"
    if [[ -n "$(jq -r '.expiredTime // ""' <<<"$inst")" \
      || "$instance_status" =~ ^(expired|freezing|frozen|unsubscribed|bootdiskexpired)$ ]]; then
      guard_paid_through "$instance_status" || exit 1
      stop_instance "$inst" || exit 1
      if [[ "$instance_status" != "unsubscribed" ]]; then
        guard_paid_through || exit 1
        unsubscribe_error=""
        unsubscribe_error="$(ctyun ecs UnsubscribeEcsInstance \
          --regionID "$REGION_ID" --clientToken "$(gen_uuid)" --instanceID "$instance_id" 2>&1 >/dev/null || true)"
        if [[ -n "$unsubscribe_error" ]]; then
          if [[ "$unsubscribe_error" == *"Ecs.Instance.StatusExpired"* ]]; then
            # 已过期实例超出自助退订窗口：天翼云在保留期结束后自动删除回收。
            # 没有可执行的自助操作，也不能当作普通失败（重试永远无法成功）；
            # 退出码 3 让平台保持可重试的删除待办态，实例消失后即自然完成。
            echo "warning: instance is expired and cannot be unsubscribed; waiting for the provider to recycle it automatically (instance_id=$instance_id)" >&2
            jq -nc --arg name "$INSTANCE_NAME" --arg id "$instance_id" \
              --arg expired "$(jq -r '.expiredTime // ""' <<<"$inst")" \
              '{status:"awaiting-provider-recycle",instance_name:$name,instance_id:$id,expired_time:$expired}' || true
            exit 3
          fi
          echo "error: instance unsubscribe failed (instance_id=$instance_id): $unsubscribe_error" >&2
          exit 1
        fi
      fi

      destroy_ready=0
      already_removed=0
      for _ in $(seq 1 60); do
        current="$(find_instance "$INSTANCE_NAME")"
        if [[ -z "$current" ]]; then
          already_removed=1
          break
        fi
        current_status="$(jq -r '.instanceStatus // .state // ""' <<<"$current" | tr '[:upper:]' '[:lower:]')"
        case "$current_status" in
          unsubscribed) destroy_ready=1; break ;;
          released|deleted) already_removed=1; break ;;
        esac
        sleep 2
      done
      if [[ "$already_removed" -eq 0 && "$destroy_ready" -eq 0 ]]; then
        echo "error: timed out waiting for instance unsubscribe (instance_id=$instance_id)" >&2
        exit 1
      fi
      if [[ "$destroy_ready" -eq 1 ]]; then
        destroy_token="$(gen_uuid)"
        ctyun_retry 3 5 ecs DestroyEcsInstance \
          --regionID "$REGION_ID" --clientToken "$destroy_token" --instanceID "$instance_id" >/dev/null 2>&1 \
          || { echo "error: instance permanent destroy failed (instance_id=$instance_id)" >&2; exit 1; }
        removed=0
        for _ in $(seq 1 60); do
          current="$(find_instance "$INSTANCE_NAME" allow-removed)"
          if [[ -z "$current" ]]; then
            removed=1
            break
          fi
          current_status="$(jq -r '.instanceStatus // .state // ""' <<<"$current" | tr '[:upper:]' '[:lower:]')"
          case "$current_status" in
            released|deleted) removed=1; break ;;
          esac
          sleep 2
        done
        if [[ "$removed" -eq 0 ]]; then
          echo "error: timed out waiting for permanent instance destroy (instance_id=$instance_id)" >&2
          exit 1
        fi
      fi
    else
      delete_token="$(gen_uuid)"
      ctyun_retry 3 5 ecs DeleteEcsInstance \
        --regionID "$REGION_ID" --clientToken "$delete_token" --instanceID "$instance_id" >/dev/null 2>&1 \
        || { echo "error: instance delete failed (instance_id=$instance_id)" >&2; exit 1; }
      # Deletion is asynchronous. Do not remove credentials or local retry
      # state while the provider still reports the original instance.
      removed=0
      for _ in $(seq 1 60); do
        current="$(find_instance "$INSTANCE_NAME")"
        if [[ -z "$current" ]]; then removed=1; break; fi
        sleep 2
      done
      if [[ "$removed" -eq 0 ]]; then
        echo "error: timed out waiting for instance deletion (instance_id=$instance_id)" >&2
        exit 1
      fi
    fi
  fi
fi
if [[ $DRY_RUN -eq 1 ]]; then
  echo "{\"status\":\"dry-run\",\"instance_name\":\"$INSTANCE_NAME\"}"
  exit 0
fi

# Artifact routing is auxiliary. A stale route should be removed, but a
# gateway outage must not turn a completed instance deletion into a failed
# worker destroy operation.
if [[ "${CATSCO_ARTIFACT_GATEWAY_ENABLED:-0}" == "1" && "$BOT_UID" =~ ^[1-9][0-9]{0,18}$ ]]; then
  if ! "$ARTIFACT_ROUTE_SCRIPT" remove "$BOT_UID" >/dev/null; then
    cleanup_marker="$ARTIFACT_ROUTE_CLEANUP_DIR/$BOT_UID.pending"
    if mkdir -p "$ARTIFACT_ROUTE_CLEANUP_DIR" && printf '%s\n' "$BOT_UID" > "$cleanup_marker"; then
      echo "warning: Artifact route cleanup failed for Agent $BOT_UID; attempting full route sync" >&2
      if "$ARTIFACT_SYNC_SCRIPT" >/dev/null 2>&1; then
        rm -f "$cleanup_marker"
      else
        echo "warning: Artifact route cleanup remains pending for Agent $BOT_UID" >&2
      fi
    else
      echo "warning: Artifact route cleanup failed for Agent $BOT_UID and could not be recorded" >&2
    fi
  else
    rm -f "$ARTIFACT_ROUTE_CLEANUP_DIR/$BOT_UID.pending"
  fi
fi

# --- 2. 删 key pair（幂等：不存在则跳过） ---
errors=""
kp="$(ctyun ecs GetEcsKeypairDetails --regionID "$REGION_ID" --projectID "$PROJECT_ID" \
  --keyPairName "$KEYPAIR_NAME" --pageNo 1 --pageSize 10 \
  | jq -r --arg n "$KEYPAIR_NAME" '.returnObj.results[]? | select(.keyPairName == $n) | .keyPairID' | head -n1)"
if [[ -n "$kp" ]]; then
  # 实测（2026-08-07）：DeleteEcsKeypair 不接受 --projectID，会报 unknown flag
  # The instance can disappear before its key attachment is released. Also
  # reconcile an accepted delete whose response was lost before retrying it.
  key_removed=0
  for attempt in $(seq 1 6); do
    if key_error="$(ctyun ecs DeleteEcsKeypair --regionID "$REGION_ID" --keyPairName "$KEYPAIR_NAME" 2>&1)"; then
      key_removed=1; break
    fi
    echo "warning: key pair cleanup attempt $attempt failed: $key_error" >&2
    if [[ "$attempt" -lt 6 ]]; then sleep 5; fi
    kp="$(ctyun ecs GetEcsKeypairDetails --regionID "$REGION_ID" --projectID "$PROJECT_ID" \
      --keyPairName "$KEYPAIR_NAME" --pageNo 1 --pageSize 10 \
      | jq -r --arg n "$KEYPAIR_NAME" '.returnObj.results[]? | select(.keyPairName == $n) | .keyPairID' | head -n1)"
    if [[ -z "$kp" ]]; then key_removed=1; break; fi
  done
  if [[ "$key_removed" -ne 1 ]]; then errors="key pair delete failed; "; fi
fi

# Keep deployment and identity state for a subsequent cleanup retry. In
# particular, a direct operator retry still needs its original region.
if [[ -n "$errors" ]]; then
  echo "error: destroy incomplete: ${errors}" >&2
  exit 1
fi

# --- 3. 清理本地 state（尽力，不阻塞结果） ---
# 防御：CTYUN_WORKER_STATE_DIR 来自环境变量——必须绝对路径、不含 .. 、
# 非根/非 HOME，否则拒绝（防止 rm -rf 逃逸到 / 或祖先目录）
if [[ -z "$STATE_DIR" || "$STATE_DIR" == "/" || "$STATE_DIR" == "//" || "$STATE_DIR" == "$HOME" \
  || "$STATE_DIR" != /* || "$STATE_DIR" == *..* ]]; then
  echo "warning: refusing to remove unsafe STATE_DIR='$STATE_DIR'" >&2
else
  [[ ! -d "$STATE_DIR" ]] || rm -rf "$STATE_DIR" 2>/dev/null || true
fi


if [[ -z "$instance_id" ]]; then
  echo "{\"status\":\"not-found\",\"instance_name\":\"$INSTANCE_NAME\"}"
else
  echo "{\"status\":\"destroyed\",\"instance_name\":\"$INSTANCE_NAME\",\"instance_id\":\"$instance_id\"}"
fi
