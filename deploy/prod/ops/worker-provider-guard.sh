#!/usr/bin/env bash
# Sourced by ECS adapters. Never infer disabled renewal from a missing field.
worker_timestamp() {
  local value="$1"
  [[ "$value" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?([Zz]|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$ ]] || {
    echo 'error: expected RFC3339 timestamp' >&2; return 1;
  }
  date -u -d "$value" '+%FT%T.%NZ'
}

# Name filters may be fuzzy. Reject truncated pages rather than assuming
# another exact match cannot exist beyond the first page.
worker_lookup() {
  local response
  response="$(ctyun ecs ListEcsInstances --regionID "$REGION_ID" --projectID "$PROJECT_ID" \
    --instanceName "$INSTANCE_NAME" --pageNo 1 --pageSize 10)" || return 1
  jq -sc --arg name "$INSTANCE_NAME" --arg id "${1:-}" --arg mode "${2:-}" '
    if length != 1 then error("invalid ECS response") else .[0].returnObj end | (.results | length) as $n
    | if (.results | type) != "array" or ($n >= 10 and .totalCount == null)
        or ((.totalCount // $n) | tonumber) != $n or ((.totalPage // 1) | tonumber) > 1
      then error("incomplete ECS list") else .results end
    | map(select(.instanceName == $name))
    | if length == 0 and $mode == "allow-removed" then empty
      elif length == 0 then error("ECS instance not found")
      elif length != 1 then error("ambiguous ECS instance name")
      elif (.[0].instanceID | test("^[a-zA-Z0-9_-]+$")) and ($id == "" or .[0].instanceID == $id)
      then .[0] else error("missing or changed ECS instance ID") end
  ' <<<"$response"
}

worker_auto_renew() {
  local response
  response="$(ctyun ecs GetEcsAutoRenewConfig --regionID "$REGION_ID" --instanceID "$1")" || return 1
  jq -ser --arg id "$1" '
    select(length == 1) | .[0].returnObj | select((.instanceID // $id) == $id)
    | .autoRenewStatus | if . == 0 or . == "0" then "false"
      elif . == 1 or . == "1" then "true" else error("unknown autoRenewStatus") end
  ' <<<"$response"
}

worker_checked_expiry() {
  local row="$1" id expiry auto
  id="$(jq -er .instanceID <<<"$row")" || return 1
  expiry="$(jq -er '.expiredTime | strings' <<<"$row")" || return 1
  expiry="$(worker_timestamp "$expiry")" || return 1
  auto="$(worker_auto_renew "$id")" || return 1
  [[ "$auto" == false ]] || { echo 'error: provider auto-renew enabled' >&2; return 1; }
  printf '%s\n' "$expiry"
}
