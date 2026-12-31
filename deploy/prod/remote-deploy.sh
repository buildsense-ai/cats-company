#!/usr/bin/env bash
set -Eeuo pipefail

root="${1:-/srv/catscompany-prod}"
revision="${2:-}"
compose_dir="$root/compose"
env_dir="$root/env"
env_file="$env_dir/prod.env"
compose_file="$compose_dir/docker-compose.yml"
health_api="${PROD_HEALTH_API:-http://127.0.0.1:26061/health}"
health_web="${PROD_HEALTH_WEB:-http://127.0.0.1:28080/health}"
health_website="${PROD_HEALTH_WEBSITE:-http://127.0.0.1:28081/health}"

compose() {
  if command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    docker compose "$@"
  fi
}

dump_deploy_failure() {
  local status=$?
  trap - ERR
  echo "production rollout failed (exit $status); capturing container logs before rollback" >&2
  compose -f "$compose_file" --env-file "$env_file" ps >&2 || true
  compose -f "$compose_file" --env-file "$env_file" logs --no-color --tail 100 server >&2 || true
  exit "$status"
}

wait_for_health() {
  local name="$1"
  local url="$2"
  local attempts="${3:-30}"
  local delay="${4:-2}"

  for attempt in $(seq 1 "$attempts"); do
    if curl -fsS -m 10 "$url" >/dev/null; then
      echo "$name health ok"
      return 0
    fi

    echo "waiting for $name health ($attempt/$attempts): $url"
    sleep "$delay"
  done

  echo "$name health check failed after $attempts attempts: $url" >&2
  curl -sS -m 10 "$url" >&2 || true
  echo >&2
  return 1
}

wait_for_worker_health() {
  local name="$1"
  local attempts="${2:-30}"
  local delay="${3:-2}"

  for attempt in $(seq 1 "$attempts"); do
    local status_json
    status_json="$(compose -f "$compose_file" --env-file "$env_file" ps --format json "$name" 2>/dev/null || true)"
    if printf '%s' "$status_json" | grep -q '"Health":"healthy"'; then
      echo "$name worker health ok"
      return 0
    fi

    echo "waiting for $name worker health ($attempt/$attempts)"
    sleep "$delay"
  done

  echo "$name worker is not healthy after $attempts attempts" >&2
  compose -f "$compose_file" --env-file "$env_file" logs --tail 100 "$name" >&2 || true
  return 1
}

env_tag_value() {
  local key="$1"
  local file="$2"
  local value
  value="$(sed -n "s/^${key}=//p" "$file" | tail -n 1 | tr -d '\r')"
  value="${value%\"}"
  value="${value#\"}"
  value="${value%\'}"
  value="${value#\'}"
  printf '%s\n' "$value" | tr -d '[:space:]'
}

image_fingerprint() {
  local image="$1"
  local inspected
  command -v docker >/dev/null 2>&1 || return 1
  inspected="$(docker image inspect --format '{{json .RootFS.Layers}} {{json .Config}}' "$image" 2>/dev/null)" || return 1
  [ -n "$inspected" ] || return 1
  printf '%s' "$inspected" | sha256sum | awk '{print $1}'
}

service_image_tag() {
  local service="$1"
  local image_repo="$2"
  local revision="$3"
  local current_tag="$4"
  local new_fingerprint current_fingerprint

  if [ -z "$current_tag" ] || [ "$current_tag" = "$revision" ]; then
    printf '%s\n' "$revision"
    return 0
  fi

  new_fingerprint="$(image_fingerprint "${image_repo}:${revision}")" || new_fingerprint=""
  current_fingerprint="$(image_fingerprint "${image_repo}:${current_tag}")" || current_fingerprint=""
  if [ -n "$new_fingerprint" ] && [ "$new_fingerprint" = "$current_fingerprint" ]; then
    echo "${service}: image layers/config unchanged (${current_tag}); reusing existing tag" >&2
    printf '%s\n' "$current_tag"
    return 0
  fi

  echo "${service}: image changed or unavailable for comparison; using ${revision}" >&2
  printf '%s\n' "$revision"
}

if [ -z "$revision" ]; then
  echo "usage: $0 <stack-root> <revision>" >&2
  exit 1
fi

mkdir -p \
  "$root/releases" \
  "$compose_dir" \
  "$env_dir" \
  "$root/secrets" \
  "$root/bin" \
  "$root/data/uploads" \
  "$root/data/dreamina-home" \
  "$root/data/dreamina-worker" \
  "$root/data/shimo-sessions" \
  "${PROD_WEBSITE_PUBLIC_ROOT:-$root/website-public}" \
  "$root/logs"

# The Shimo worker image runs as its unprivileged `node` user and writes
# encrypted login snapshots into this bind mount.  `mkdir` above creates the
# directory as the deploying user, so the container could read it but never
# write it, and every finished Shimo login failed to persist.  Hand it to the
# image user explicitly instead.
shimo_state_dir="$root/data/shimo-sessions"
shimo_state_uid=1000
shimo_state_gid=1000
if [ "$(id -u)" -eq 0 ]; then
  chown -R "$shimo_state_uid:$shimo_state_gid" "$shimo_state_dir" && chmod 700 "$shimo_state_dir"
elif sudo -n true 2>/dev/null; then
  sudo -n chown -R "$shimo_state_uid:$shimo_state_gid" "$shimo_state_dir" && sudo -n chmod 700 "$shimo_state_dir"
else
  echo "warning: cannot hand $shimo_state_dir to uid $shimo_state_uid; finished Shimo logins will not be saved" >&2
fi

if [ ! -f "$compose_file" ]; then
  echo "missing compose file: $compose_file" >&2
  exit 1
fi

if [ ! -f "$env_file" ]; then
  if [ -f "$env_dir/env.prod.example" ]; then
    cp "$env_dir/env.prod.example" "$env_file"
    echo "created template env file at $env_file" >&2
    echo "fill real secrets, then rerun deploy" >&2
  else
    echo "missing env file: $env_file" >&2
  fi
  exit 1
fi

if [ -n "${GHCR_USERNAME:-}" ] && [ -n "${GHCR_TOKEN:-}" ]; then
  printf '%s\n' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USERNAME" --password-stdin >/dev/null
fi

# The prod environment requests activation; only a checked candidate can
# persist it. Do not inherit a local Compose override or a stale prod.env bit.
unset CATSCO_TASK_INPUTS CATSCO_TASK_ZOS_ENDPOINT CATSCO_TASK_ZOS_REGION CATSCO_TASK_ZOS_BUCKET
unset SERVER_IMAGE_TAG SHIMO_WORKER_IMAGE_TAG WEB_IMAGE_TAG WEBSITE_IMAGE_TAG
export TASK_INPUTS_REQUESTED="${TASK_INPUTS_REQUESTED:-0}"
if [ "${TASK_PRIVATE_ZOS:-0}" = 1 ]; then
  # Pin the reviewed destination; credentials stay in the existing server env.
  export CATSCO_TASK_ZOS_ENDPOINT=https://huanan2.zos.ctyun.cn
  export CATSCO_TASK_ZOS_REGION=cn-huanan-02
  export CATSCO_TASK_ZOS_BUCKET=catsco-task-private-8b8be19b3dec
fi
if [ "$TASK_INPUTS_REQUESTED" = 1 ] || { [ "${TASK_PRIVATE_ZOS:-0}" = 1 ] && [ "${TASK_STORAGE_PROBE:-0}" = 1 ]; }; then
  if (
    cd "$compose_dir" || exit 1
    export IMAGE_TAG="$revision"
    export SERVER_IMAGE_TAG="$revision"
    if [ "${SKIP_IMAGE_PULL:-0}" != 1 ]; then
      compose -f "$compose_file" --env-file "$env_file" pull server || exit 1
    fi
    compose -f "$compose_file" --env-file "$env_file" run --rm --no-deps -T -e CATSCO_TASK_INPUTS=0 server \
      timeout -k 5 105 ./openchat-server --check-task-inputs </dev/null
  ); then
    echo 'Task storage preflight passed with the candidate server identity.'
  elif [ "$TASK_INPUTS_REQUESTED" = 1 ]; then
    echo 'Task input preflight failed; the running stack was not replaced.' >&2
    exit 1
  else
    echo 'Task storage probe failed; task inputs remain disabled.' >&2
    unset CATSCO_TASK_ZOS_ENDPOINT CATSCO_TASK_ZOS_REGION CATSCO_TASK_ZOS_BUCKET
  fi
fi

# Check the candidate schema while the current API still serves traffic.
# Compose gives these overrides precedence without rewriting the live env file.
db_driver="$(sed -n 's/^OC_DB_DRIVER=//p' "$env_file" | tail -n 1 | tr -d '[:space:]\042\047' | tr '[:upper:]' '[:lower:]')"
case "$(printf '%s' "${OC_DB_DRIVER:-$db_driver}" | tr '[:upper:]' '[:lower:]')" in
  postgres|postgresql)
    (
      cd "$compose_dir" || exit 1
      export IMAGE_TAG="$revision"
      export SERVER_IMAGE_TAG="$revision"
      export DREAMINA_IMAGE_TAG="$revision"
      if [ "${SKIP_IMAGE_PULL:-0}" != "1" ]; then
        compose -f "$compose_file" --env-file "$env_file" pull server || exit 1
      fi
      compose -f "$compose_file" --env-file "$env_file" run --rm --no-deps -T server \
        timeout -k 5 105 ./openchat-server tinode.conf --prepare-postgres-schema </dev/null
    ) || { echo 'Schema preflight failed; the running stack was not replaced.' >&2; exit 1; }
    ;;
esac

# Stage the next environment until all pre-switch checks have passed.
candidate_env="$(mktemp "$env_file.candidate.XXXXXX")"
trap 'rm -f -- "$candidate_env"' EXIT
cp -p -- "$env_file" "$candidate_env"

python3 - <<PY
import os
from pathlib import Path

p = Path(r"$candidate_env")
text = p.read_text(encoding="utf-8", errors="replace").replace("\ufeff", "")

updates = {
    "CATSCO_TASK_INPUTS": "1" if os.environ.get("TASK_INPUTS_REQUESTED") == "1" else "0",
    "CATSCO_TASK_ZOS_ENDPOINT": os.environ.get("CATSCO_TASK_ZOS_ENDPOINT", ""),
    "CATSCO_TASK_ZOS_REGION": os.environ.get("CATSCO_TASK_ZOS_REGION", ""),
    "CATSCO_TASK_ZOS_BUCKET": os.environ.get("CATSCO_TASK_ZOS_BUCKET", ""),
    "GHCR_REGISTRY": "${GHCR_REGISTRY:-ghcr.io}",
    "GHCR_OWNER": "${GHCR_OWNER:-}",
    "IMAGE_TAG": "$revision",
    "DREAMINA_IMAGE_TAG": "$revision",
    "SERVER_IMAGE_TAG": "$revision",
    "SHIMO_WORKER_IMAGE_TAG": "$revision",
    "WEB_IMAGE_TAG": "$revision",
    "WEBSITE_IMAGE_TAG": "$revision",
    "CATSCO_IMAGE_TIMEOUT_SECONDS": "${CATSCO_IMAGE_TIMEOUT_SECONDS:-540}",
    "CATSCO_ARTIFACT_INDEX_URL": os.environ.get("CATSCO_ARTIFACT_INDEX_URL", ""),
    "CATSCO_ARTIFACT_MANAGEMENT_URL": os.environ.get("CATSCO_ARTIFACT_MANAGEMENT_URL", ""),
    "CATSCO_ARTIFACT_MANAGEMENT_TOKEN": os.environ.get("CATSCO_ARTIFACT_MANAGEMENT_TOKEN", ""),
    "CATSCO_ARTIFACT_DNS_ACCESS_KEY": os.environ.get("CATSCO_ARTIFACT_DNS_ACCESS_KEY", ""),
    "CATSCO_ARTIFACT_DNS_SECRET_KEY": os.environ.get("CATSCO_ARTIFACT_DNS_SECRET_KEY", ""),
}

lines = []
seen = set()
for raw_line in text.splitlines():
    line = raw_line
    if "=" in line and not line.lstrip().startswith("#"):
        key, _, value = line.partition("=")
        if key in updates and updates[key]:
            line = f"{key}={updates[key]}"
            seen.add(key)
    lines.append(line)

for key, value in updates.items():
    if value and key not in seen:
        lines.append(f"{key}={value}")

p.write_text("\n".join(lines) + "\n", encoding="utf-8")
PY

python3 "$compose_dir/sync-artifact-node-env.py" "$candidate_env"

allow_shared_db_user="$(sed -n 's/^ALLOW_SHARED_DB_USER=//p' "$candidate_env" | tail -n 1)"
db_driver="$(sed -n 's/^OC_DB_DRIVER=//p' "$candidate_env" | tail -n 1)"
db_dsn="$(sed -n 's/^OC_DB_DSN=//p' "$candidate_env" | tail -n 1)"
db_user="${db_dsn%%:*}"

if [ "${db_driver:-mysql}" = "mysql" ] && [ "${allow_shared_db_user:-0}" != "1" ] && [ "$db_user" = "openchat" ]; then
  cat >&2 <<EOF
refusing deploy: OC_DB_DSN is using the shared MySQL DB user "openchat"
while ALLOW_SHARED_DB_USER is not enabled.

Use a dedicated database user for production containers when possible.

If sharing this user is intentional, set:
ALLOW_SHARED_DB_USER=1
EOF
  exit 1
fi

if [ ! -x "$root/bin/dreamina" ]; then
  echo "missing executable Dreamina CLI: $root/bin/dreamina" >&2
  exit 1
fi
if [ ! -f "$root/data/dreamina-home/.local/share/dreamina/byted_cli_user_token.json" ]; then
  echo "missing shared Dreamina login state under $root/data/dreamina-home" >&2
  exit 1
fi
if [ ! -f /etc/ssl/certs/ca-certificates.crt ]; then
  echo "missing host CA bundle: /etc/ssl/certs/ca-certificates.crt" >&2
  exit 1
fi

if [ "${SKIP_IMAGE_PULL:-0}" != "1" ]; then
  (
    cd "$compose_dir"
    compose -f "$compose_file" --env-file "$candidate_env" pull server dreamina-worker web website
  )
fi

registry="$(env_tag_value GHCR_REGISTRY "$candidate_env")"
owner="$(env_tag_value GHCR_OWNER "$candidate_env")"
current_image_tag="$(env_tag_value IMAGE_TAG "$env_file")"
current_server_tag="$(env_tag_value SERVER_IMAGE_TAG "$env_file")"
current_dreamina_tag="$(env_tag_value DREAMINA_IMAGE_TAG "$env_file")"
current_shimo_worker_tag="$(env_tag_value SHIMO_WORKER_IMAGE_TAG "$env_file")"
current_web_tag="$(env_tag_value WEB_IMAGE_TAG "$env_file")"
current_website_tag="$(env_tag_value WEBSITE_IMAGE_TAG "$env_file")"
current_server_tag="${current_server_tag:-$current_image_tag}"
current_dreamina_tag="${current_dreamina_tag:-$current_image_tag}"
current_shimo_worker_tag="${current_shimo_worker_tag:-$current_image_tag}"
current_web_tag="${current_web_tag:-$current_image_tag}"
current_website_tag="${current_website_tag:-$current_image_tag}"

effective_server_tag="$revision"
effective_dreamina_tag="$revision"
effective_shimo_worker_tag="$revision"
effective_web_tag="$revision"
effective_website_tag="$revision"
if [ -n "$registry" ] && [ -n "$owner" ]; then
  effective_server_tag="$(service_image_tag "server/creation-review" "${registry}/${owner}/cats-company-server" "$revision" "$current_server_tag")"
  effective_dreamina_tag="$(service_image_tag dreamina-worker "${registry}/${owner}/cats-company-dreamina-worker" "$revision" "$current_dreamina_tag")"
  effective_shimo_worker_tag="$(service_image_tag shimo-worker "${registry}/${owner}/cats-company-shimo-worker" "$revision" "$current_shimo_worker_tag")"
  effective_web_tag="$(service_image_tag web "${registry}/${owner}/cats-company-web" "$revision" "$current_web_tag")"
  effective_website_tag="$(service_image_tag website "${registry}/${owner}/cats-company-website" "$revision" "$current_website_tag")"
else
  echo "GHCR_REGISTRY or GHCR_OWNER missing; using revision tags for all services" >&2
fi

echo "effective image tags: server=${effective_server_tag} dreamina-worker=${effective_dreamina_tag} shimo-worker=${effective_shimo_worker_tag} web=${effective_web_tag} website=${effective_website_tag}" >&2

python3 - <<PY
from pathlib import Path

p = Path(r"$candidate_env")
text = p.read_text(encoding="utf-8", errors="replace").replace("\ufeff", "")
updates = {
    "SERVER_IMAGE_TAG": "$effective_server_tag",
    "DREAMINA_IMAGE_TAG": "$effective_dreamina_tag",
    "SHIMO_WORKER_IMAGE_TAG": "$effective_shimo_worker_tag",
    "WEB_IMAGE_TAG": "$effective_web_tag",
    "WEBSITE_IMAGE_TAG": "$effective_website_tag",
}
lines = []
seen = set()
for raw_line in text.splitlines():
    if "=" in raw_line and not raw_line.lstrip().startswith("#"):
        key, _, _ = raw_line.partition("=")
        if key in updates:
            lines.append(f"{key}={updates[key]}")
            seen.add(key)
            continue
    lines.append(raw_line)

for key, value in updates.items():
    if key not in seen:
        lines.append(f"{key}={value}")

p.write_text("\n".join(lines) + "\n", encoding="utf-8")
PY

if [ -f "$root/CURRENT_REVISION" ]; then
  cp "$root/CURRENT_REVISION" "$root/PREVIOUS_REVISION"
fi
if [ -n "${3:-}" ]; then
  printf '%s\n' "$3" > "$root/ROLLOUT_ATTEMPT"
fi
mv -f -- "$candidate_env" "$env_file"
cd "$compose_dir"
trap dump_deploy_failure ERR
compose -f "$compose_file" --env-file "$env_file" up -d

# Startup schema work can delay readiness. Wait for the API before entering
# its container; an immediate exec can race a restarting server process.
wait_for_health "api" "$health_api"

# Gateway tooling must understand both route kinds before public workers are
# issued. Ship it through the same deployment as the control-plane scripts.
# `docker compose exec` inherits stdin.  This script is streamed to the host
# through `ssh ... bash -s`, so an inheriting child would swallow every command
# after this line and silently skip them.  Keep stdin detached.
compose -f "$compose_file" --env-file "$env_file" exec -T server /opt/catsco/ops/update-artifact-gateway-route.sh < /dev/null
compose -f "$compose_file" --env-file "$env_file" ps

printf '%s\n' "$revision" > "$root/CURRENT_REVISION"

# The web container resolves `server` through the Docker DNS resolver on
# every request (deploy/nginx/nginx.conf), so a server recreation no longer
# strands nginx on the previous address and no follow-up web recreate is
# needed.  Waiting for web health below still guards deploys that recreate
# the web container itself.
wait_for_health "web" "$health_web"
wait_for_health "website" "$health_website"

compose_profiles="$(sed -n 's/^COMPOSE_PROFILES=//p' "$env_file" | tail -n 1)"
if printf '%s' "$compose_profiles" | tr ',' '\n' | grep -qx 'shimo'; then
  shimo_worker_port="$(sed -n 's/^PROD_SHIMO_WORKER_HOST_PORT=//p' "$env_file" | tail -n 1)"
  wait_for_health "Shimo worker" "http://127.0.0.1:${shimo_worker_port:-26070}/healthz"
fi

# The worker boots slower than the rest of the stack now that the rollout is
# fast; a single `ps` snapshot raced its health check and failed the deploy
# (2026-09-18). Wait for it with the same bounded pattern as the others.
wait_for_worker_health dreamina-worker

echo "deployed revision $revision to $root"
