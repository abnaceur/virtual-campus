#!/usr/bin/env bash
set -euo pipefail
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.."&&pwd)"
E="$R/contrib/docker/.env.dev"
T="$R/contrib/docker/.env.dev.template"
C="$R/contrib/docker/docker-compose.dev.yaml"
H="$R/contrib/docker/docker-compose.host-gateway.yaml"
docker info >/dev/null
[[ -f "$E" ]]||cp "$T" "$E"
"$R/scripts/generate-dev-cert.sh"
docker compose --env-file "$E" -f "$C" -f "$H" config >/dev