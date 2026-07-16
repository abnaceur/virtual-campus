#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
ENV_TEMPLATE="$ROOT_DIR/contrib/docker/.env.dev.template"
COMPOSE_FILE="$ROOT_DIR/contrib/docker/docker-compose.dev.yaml"
HOST_GATEWAY_COMPOSE_FILE="$ROOT_DIR/contrib/docker/docker-compose.host-gateway.yaml"

if [[ ! -f "$ENV_FILE" ]]; then
  ENV_FILE="$ENV_TEMPLATE"
fi

cd "$ROOT_DIR"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" -f "$HOST_GATEWAY_COMPOSE_FILE" down
