#!/usr/bin/env bash
set -euo pipefail

root="${1:-/srv/catscompany-prod}"
compose_file="$root/compose/docker-compose.yml"
env_file="$root/env/prod.env"

# Automatic rollback is scoped to the attempt that began stack replacement.
# With no attempt argument, preserve the manual rollback command.
if [ -n "${2:-}" ] && [ "$(cat "$root/ROLLOUT_ATTEMPT" 2>/dev/null || true)" != "$2" ]; then
  echo "rollout did not reach stack replacement; leaving the running stack alone"
  exit 0
fi

compose() {
  if command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    docker compose "$@"
  fi
}

# Rolling the images back only moves the stack; the containers still have to come
# up. A host-side configuration the previous image also refuses keeps production
# down, and reporting success anyway is what let a crash-looping stack sit behind
# a green rollback step (2026-12-09). The caller treats a non-zero exit as "rollback
# did not restore service" and pages a human.
wait_for_health() {
  local name="$1"
  local url="$2"
  local attempts="${3:-30}"
  local delay="${4:-2}"

  for attempt in $(seq 1 "$attempts"); do
    if curl -fsS -m 10 "$url" >/dev/null 2>&1; then
      echo "rollback: $name health ok"
      return 0
    fi
    echo "rollback: waiting for $name health ($attempt/$attempts): $url"
    sleep "$delay"
  done

  echo "rollback: $name is still unhealthy after $attempts attempts: $url" >&2
  return 1
}

if [ ! -f "$root/PREVIOUS_REVISION" ]; then
  echo "missing previous revision file: $root/PREVIOUS_REVISION" >&2
  exit 1
fi

previous_revision="$(cat "$root/PREVIOUS_REVISION")"
current_worker_revision="$(sed -n 's/^DREAMINA_IMAGE_TAG=//p' "$env_file" | tail -n 1)"
registry="$(sed -n 's/^GHCR_REGISTRY=//p' "$env_file" | tail -n 1)"
owner="$(sed -n 's/^GHCR_OWNER=//p' "$env_file" | tail -n 1)"
registry="${registry:-ghcr.io}"
worker_revision="${current_worker_revision:-$previous_revision}"
if docker image inspect "${registry}/${owner}/cats-company-dreamina-worker:${previous_revision}" >/dev/null 2>&1; then
  worker_revision="$previous_revision"
fi

python3 - <<PY
from pathlib import Path

p = Path(r"$env_file")
text = p.read_text(encoding="utf-8", errors="replace").replace("\ufeff", "")

updates = {
    "CATSCO_TASK_INPUTS": "0",
    "IMAGE_TAG": "$previous_revision",
    "SERVER_IMAGE_TAG": "$previous_revision",
    "DREAMINA_IMAGE_TAG": "$worker_revision",
    "SHIMO_WORKER_IMAGE_TAG": "$previous_revision",
    "WEB_IMAGE_TAG": "$previous_revision",
    "WEBSITE_IMAGE_TAG": "$previous_revision",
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

cd "$root/compose"
if [ "${SKIP_IMAGE_PULL:-0}" != "1" ]; then
  server_image="${registry}/${owner}/cats-company-server:${previous_revision}"
  web_image="${registry}/${owner}/cats-company-web:${previous_revision}"
  # Rollback must work during a registry outage when both immutable images
  # are already cached on the host.
  if docker image inspect "$server_image" >/dev/null 2>&1 \
      && docker image inspect "$web_image" >/dev/null 2>&1; then
    echo "using locally cached rollback images for $previous_revision"
  else
    compose -f "$compose_file" --env-file "$env_file" pull server web
  fi
fi
compose -f "$compose_file" --env-file "$env_file" up -d
compose -f "$compose_file" --env-file "$env_file" ps
printf '%s\n' "$previous_revision" > "$root/CURRENT_REVISION"

# The stack counts as restored only once it is serving again. Waiting here turns a
# rollback that cannot fix production — for example a host-side config the previous
# image rejects too — into a loud failure instead of a green step over a broken
# stack.
failures=0
wait_for_health api "${PROD_HEALTH_API:-http://127.0.0.1:26061/health}" || failures=$((failures + 1))
wait_for_health web "${PROD_HEALTH_WEB:-http://127.0.0.1:28080/health}" || failures=$((failures + 1))

if [ "$failures" -gt 0 ]; then
  echo "rollback to revision $previous_revision did not restore production ($failures unhealthy service(s)); manual intervention required" >&2
  compose -f "$compose_file" --env-file "$env_file" ps >&2 || true
  compose -f "$compose_file" --env-file "$env_file" logs --no-color --tail 80 server >&2 || true
  exit 1
fi

echo "rolled back production stack to revision $previous_revision and verified health"
