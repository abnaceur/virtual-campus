#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

check() {
  local name="$1"
  local url="$2"
  local expected="$3"
  local code

  code="$(curl -sS -o /tmp/dev-smoke-body.$$ -w '%{http_code}' "$url")"
  if [[ "$code" != "$expected" ]]; then
    echo "$name failed: expected $expected from $url, got $code"
    exit 1
  fi
  echo "$name ok ($code)"
}

check "play" "http://play.1122.localhost/ping" "200"
check "front" "http://front.1122.localhost" "200"
check "api" "http://api.1122.localhost/ping" "200"
check "map-storage-api" "http://map-storage.1122.localhost" "401"
check "map-storage-ui" "http://map-storage.1122.localhost/ui/" "200"
check "uploader" "http://uploader.1122.localhost/ping" "200"
check "maps" "http://maps.1122.localhost/starter/map.json" "200"
check "jitsi" "http://meet.1122.localhost" "200"
check "traefik" "http://traefik.1122.localhost/api/version" "200"
