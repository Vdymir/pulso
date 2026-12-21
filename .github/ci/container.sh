#!/usr/bin/env bash
set -euo pipefail

# A unique Compose project keeps this disposable SQLite volume separate from user data.
secret_dir=$(mktemp -d)
export PULSO_SECRET_FILE="$secret_dir/admin_token"
export PULSO_HOST_PORT=0 PULSO_BIND_ADDRESS=127.0.0.1
unset ADMIN_TOKEN
openssl rand -hex 32 > "$PULSO_SECRET_FILE"
chmod 444 "$PULSO_SECRET_FILE"
export COMPOSE_PROJECT_NAME="pulso-test-$(openssl rand -hex 8)"
compose() { docker compose -f docker-compose.yml -f compose.secrets.yml "$@"; }
trap 'compose down --volumes --rmi local; rm -f "$PULSO_SECRET_FILE"; rmdir "$secret_dir"' EXIT
compose up --build -d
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
endpoint=$(compose port pulso 4318)
printf 'Authorization: Bearer %s\n' "$(cat "$PULSO_SECRET_FILE")" |
  curl -fsS -H @- -H 'Content-Type: application/json' --data '{"name":"Container test"}' "http://$endpoint/api/apps" >/dev/null
compose restart pulso
check | grep -q 'Container test'
