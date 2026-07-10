#!/bin/sh
set -eu
R=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
E="$R/contrib/docker/.env.dev"
[ -f "$E" ] || cp "$R/contrib/docker/.env.dev.template" "$E"
"$R/scripts/generate-dev-cert.sh"
docker compose --env-file "$E" -f "$R/contrib/docker/docker-compose.dev.yaml" -f "$R/contrib/docker/docker-compose.host-gateway.yaml" up -d
