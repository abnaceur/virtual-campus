#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$ROOT_DIR/contrib/docker/docker-compose.dev.yaml" -f "$ROOT_DIR/contrib/docker/docker-compose.host-gateway.yaml")

# shellcheck source=scripts/lib/jitsi-env.sh
source "$ROOT_DIR/scripts/lib/jitsi-env.sh"

"$ROOT_DIR/scripts/init-jitsi-dev-env.sh" >/dev/null

echo "Local Jitsi status"
echo "Domain: $(jitsi_env_value "$ENV_FILE" JITSI_URL)"
echo "Public URL: $(jitsi_env_value "$ENV_FILE" JITSI_PUBLIC_URL)"
echo "Private mode: $(jitsi_env_value "$ENV_FILE" JITSI_PRIVATE_MODE)"
echo "Image: $(jitsi_env_value "$ENV_FILE" JITSI_IMAGE_REPO)/<component>:$(jitsi_env_value "$ENV_FILE" JITSI_IMAGE_VERSION)"
echo "JVB advertised IPs: $(jitsi_env_value "$ENV_FILE" JVB_ADVERTISE_IPS)"
echo "JVB UDP port: $(jitsi_env_value "$ENV_FILE" JVB_PORT)"
echo
"${COMPOSE[@]}" ps jitsi-web prosody jicofo jvb
echo
echo "Published JVB UDP endpoint:"
"${COMPOSE[@]}" port --protocol udp jvb "$(jitsi_env_value "$ENV_FILE" JVB_PORT)" 2>/dev/null || echo "not published"
echo
echo "Recent Jitsi authentication or bridge errors:"
"${COMPOSE[@]}" logs --tail=200 prosody jicofo jvb 2>/dev/null \
  | grep -Ei 'not-authorized|auth|jwt|token|error|failed|brewery|bridge|muc|disconnect' \
  | tail -n 40 \
  || true
