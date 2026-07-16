#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$ROOT_DIR/contrib/docker/docker-compose.dev.yaml" -f "$ROOT_DIR/contrib/docker/docker-compose.host-gateway.yaml")

# shellcheck source=scripts/lib/jitsi-env.sh
source "$ROOT_DIR/scripts/lib/jitsi-env.sh"

"$ROOT_DIR/scripts/init-jitsi-dev-env.sh"
"$ROOT_DIR/scripts/generate-dev-cert.sh"
jitsi_validate_mode "$ENV_FILE"
"${COMPOSE[@]}" config >/dev/null

jvb_port="$(jitsi_env_value "$ENV_FILE" JVB_PORT)"
jvb_port="${jvb_port:-10000}"
if command -v ss >/dev/null 2>&1 && ss -H -lun "sport = :$jvb_port" | grep -q .; then
  if ! "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -qx jvb; then
    echo "UDP port $jvb_port is already in use. Set JVB_PORT or stop the conflicting service." >&2
    exit 1
  fi
  echo "UDP port $jvb_port is already published by this project's JVB service."
fi

"${COMPOSE[@]}" up -d
"$ROOT_DIR/scripts/jitsi-smoke-test.sh"
cat <<EOF
Campus: https://play.1122.localhost
Jitsi: https://meet.1122.localhost
Admin: https://admin.1122.localhost
Traefik: https://traefik.1122.localhost
EOF
