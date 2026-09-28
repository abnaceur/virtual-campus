#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../contrib/docker"
exec docker compose --env-file .env.production -f docker-compose.prod.yaml "$@"
