#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" != "--confirm" ]]; then
  echo "Usage: scripts/jitsi-reset.sh --confirm" >&2
  echo "This resets only Jitsi containers and Jitsi configuration volumes." >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$ROOT_DIR/contrib/docker/docker-compose.dev.yaml" -f "$ROOT_DIR/contrib/docker/docker-compose.host-gateway.yaml")

"$ROOT_DIR/scripts/init-jitsi-dev-env.sh" >/dev/null

"${COMPOSE[@]}" stop jitsi-web jvb jicofo prosody
"${COMPOSE[@]}" rm -f -v jitsi-web jvb jicofo prosody

project_name="$("${COMPOSE[@]}" config --format json | grep -o '"name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | cut -d: -f2 | tr -d '" ' || true)"
project_name="${project_name:-1122-virtual-campus-dev}"

for volume in \
  "${project_name}_jitsi-web-config" \
  "${project_name}_jitsi-web-storage" \
  "${project_name}_jitsi-transcripts" \
  "${project_name}_jitsi-prosody-config" \
  "${project_name}_jitsi-prosody-plugins" \
  "${project_name}_jitsi-prosody-data" \
  "${project_name}_jitsi-jicofo-config" \
  "${project_name}_jitsi-jvb-config"; do
  docker volume rm "$volume" >/dev/null 2>&1 || true
done

"${COMPOSE[@]}" up -d prosody jicofo jvb jitsi-web
"$ROOT_DIR/scripts/jitsi-smoke-test.sh"
