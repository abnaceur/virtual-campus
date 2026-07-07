#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_TEMPLATE="$ROOT_DIR/contrib/docker/.env.dev.template"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE_FILE="$ROOT_DIR/contrib/docker/docker-compose.dev.yaml"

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

print_urls() {
  cat <<'EOF'
Local development URLs:
  http://play.1122.localhost
  http://front.1122.localhost
  http://api.1122.localhost
  http://room-api.1122.localhost
  http://map-storage.1122.localhost
  http://uploader.1122.localhost
  http://icon.1122.localhost
  http://maps.1122.localhost
  http://meet.1122.localhost
  http://traefik.1122.localhost
EOF
}

cd "$ROOT_DIR"
ensure_docker
ensure_env_file
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" config >/dev/null
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d
print_urls
