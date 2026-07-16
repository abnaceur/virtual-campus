#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_TEMPLATE="$ROOT_DIR/contrib/docker/.env.dev.template"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE_FILE="$ROOT_DIR/contrib/docker/docker-compose.dev.yaml"
CERT_SCRIPT="$ROOT_DIR/scripts/generate-dev-cert.sh"
JITSI_ENV_SCRIPT="$ROOT_DIR/scripts/init-jitsi-dev-env.sh"

ensure_docker() {
  if ! docker info >/dev/null 2>&1; then
    echo "Docker does not appear to be running."
    exit 1
  fi
}

ensure_env_file() {
  if [[ ! -f "$ENV_FILE" ]]; then
    cp "$ENV_TEMPLATE" "$ENV_FILE"
    echo "Created $ENV_FILE from template."
  fi
}

cd "$ROOT_DIR"
ensure_docker
ensure_env_file
"$JITSI_ENV_SCRIPT"
"$CERT_SCRIPT"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" pull
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --force-recreate
