#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_TEMPLATE="$ROOT_DIR/contrib/docker/.env.dev.template"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE_FILE="$ROOT_DIR/contrib/docker/docker-compose.dev.yaml"
CERT_SCRIPT="$ROOT_DIR/scripts/generate-dev-cert.sh"

ensure_docker() {
  if ! docker info >/dev/null 2>&1; then
    echo "Docker does