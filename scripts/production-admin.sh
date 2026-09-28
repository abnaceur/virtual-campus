#!/usr/bin/env bash
set -euo pipefail
set +x
cd "$(dirname "$0")/../contrib/docker"
IFS= read -r -s -p 'Initial admin password (16+ characters): ' password </dev/tty
printf '\n' >/dev/tty
IFS= read -r -s -p 'Confirm password: ' confirmation </dev/tty
printf '\n' >/dev/tty
trap 'unset password confirmation' EXIT
[[ "$password" == "$confirmation" ]] || { echo 'Passwords differ.' >&2; exit 1; }
printf '%s' "$password" | docker compose --env-file .env.production -f docker-compose.prod.yaml exec -T admin-space node bootstrap-admin.js
