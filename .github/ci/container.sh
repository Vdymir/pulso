#!/usr/bin/env bash
set -euo pipefail

# Usage: container.sh [image]. Without an image, builds the one of this checkout.
# A unique Compose project keeps this disposable SQLite volume separate from user data.
secret_dir=$(mktemp -d)
export PULSO_SECRET_FILE="$secret_dir/admin_token"
export PULSO_HOST_PORT=0 PULSO_BIND_ADDRESS=127.0.0.1
export PULSO_BACKUP_DIR=/data/backups
unset ADMIN_TOKEN
openssl rand -hex 32 > "$PULSO_SECRET_FILE"
chmod 444 "$PULSO_SECRET_FILE"
export COMPOSE_PROJECT_NAME="pulso-test-$(openssl rand -hex 8)"
if [ $# -gt 0 ]; then
  export PULSO_IMAGE=$1
  up=(up -d --no-build --pull never)
  down=(down --volumes)
else
  export PULSO_IMAGE="$COMPOSE_PROJECT_NAME"
  up=(up -d --build)
  down=(down --volumes --rmi all)
fi
# Same health check as the image, asked every second instead of every five while the server starts.
cat > "$secret_dir/health.yml" <<'YAML'
services:
  pulso:
    healthcheck:
      start_period: 60s
      start_interval: 1s
YAML
compose() { docker compose -f docker-compose.yml -f compose.secrets.yml -f "$secret_dir/health.yml" "$@"; }
trap 'compose "${down[@]}"; rm -f "$PULSO_SECRET_FILE" "$secret_dir/health.yml"; rmdir "$secret_dir"' EXIT
compose "${up[@]}"
compose exec -T pulso sh -ec '
  test "$(id -u)" != 0
  test -z "${ADMIN_TOKEN:-}"
  test -r "$ADMIN_TOKEN_FILE"
  test -w /data
  test ! -w /app
'
check() {
  local endpoint
  endpoint=$(compose port pulso 4318)
  printf 'Authorization: Bearer %s\n' "$(cat "$PULSO_SECRET_FILE")" |
    curl --retry 8 --retry-all-errors --retry-delay 1 -fsS -H @- "http://$endpoint/api/apps"
}
healthy() {
  local container status
  container=$(compose ps -q pulso)
  for _ in $(seq 60); do
    status=$(docker inspect --format '{{.State.Health.Status}}' "$container")
    [ "$status" = healthy ] && return
    sleep 1
  done
  echo "Container is $status, not healthy" >&2
  docker inspect --format '{{json .State.Health.Log}}' "$container" >&2
  return 1
}
check >/dev/null
healthy
# The traces and logs of backends have their own file in the same volume.
compose exec -T pulso test -w /data/pulso-telemetry.db
endpoint=$(compose port pulso 4318)
printf 'Authorization: Bearer %s\n' "$(cat "$PULSO_SECRET_FILE")" |
  curl -fsS -H @- -H 'Content-Type: application/json' --data '{"name":"Container test"}' "http://$endpoint/api/apps" >/dev/null
compose restart pulso
# Read whole outputs before looking at them. `head` and `grep -q` leave early, and then the command that is still
# writing fails, which `pipefail` turns into a failed check.
apps=$(check)
grep -q 'Container test' <<<"$apps"

# Back up while the server runs, then restore with it stopped. The scheduled backup ran at the first start.
backup() { compose exec -T pulso bun apps/server/src/backup-cli.ts "$@"; }
backups=$(backup list)
grep -q '^pulso-' <<<"$backups"
backup create
backups=$(backup list)
name=${backups%% *}
if backup restore "$name"; then
  echo "Restored over a running server" >&2
  exit 1
fi
endpoint=$(compose port pulso 4318)
printf 'Authorization: Bearer %s\n' "$(cat "$PULSO_SECRET_FILE")" |
  curl -fsS -H @- -H 'Content-Type: application/json' --data '{"name":"After the backup"}' "http://$endpoint/api/apps" >/dev/null
compose stop pulso
compose run --rm -T pulso bun apps/server/src/backup-cli.ts restore "$name"
compose up -d --no-build --pull never
apps=$(check)
grep -q 'Container test' <<<"$apps"
if grep -q 'After the backup' <<<"$apps"; then
  echo "The restore kept data newer than the backup" >&2
  exit 1
fi
