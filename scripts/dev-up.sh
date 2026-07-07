#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_TEMPLATE="$ROOT_DIR/contrib/docker/.env.dev.template"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE_FILE="$ROOT_DIR/contrib/docker/docker-compose.dev.yaml"
CERT_SCRIPT="$ROOT_DIR/scripts/generate-dev-cert.sh"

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
  https://play.1122.localhost
  https://admin.1122.localhost
  https://front.1122.localhost
  https://api.1122.localhost
  https://room-api.1122.localhost
  https://map-storage.1122.localhost
  https://uploader.1122.localhost
  https://icon.1122.localhost
  https://maps.1122.localhost
  https://meet.1122.localhost
  https://traefik.1122.localhost

HTTP on port 80 redirects to HTTPS.
Client login is disabled until its 1122 Gateway OAuth client is configured in the Admin Space.
The first browser visit will warn about the local self-signed certificate unless you trust contrib/docker/certs/dev-cert.pem.
EOF
}

cd "$ROOT_DIR"
ensure_docker
ensure_env_file
"$CERT_SCRIPT"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" config >/dev/null
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d
print_urls
