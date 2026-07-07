#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

check() {
  local name="$1"
  local url="$2"
  local expected="$3"
  local code
  local curl_args=(-sS -o /tmp/dev-smoke-body.$$ -w '%{http_code}')

  if [[ "$url" == https://* ]]; then
    curl_args=(-k "${curl_args[@]}")
  fi

  code="$(curl "${curl_args[@]}" "$url")"
  if [[ "$code" != "$expected" ]]; then
    echo "$name failed: expected $expected from $url, got $code"
    exit 1
  fi
  echo "$name ok ($code)"
}

check "play-login-disabled" "https://play.1122.localhost/ping" "503"
check "admin" "https://admin.1122.localhost/health" "200"
check "admin-login" "https://admin.1122.localhost/login" "200"
check "oauth-guard" "https://play.1122.localhost/auth/health" "200"
check "front" "https://front.1122.localhost" "200"
check "api" "https://api.1122.localhost/ping" "200"
check "map-storage-api" "https://map-storage.1122.localhost" "401"
check "map-storage-ui" "https://map-storage.1122.localhost/ui/" "200"
check "uploader" "https://uploader.1122.localhost/ping" "200"
check "maps" "https://maps.1122.localhost/starter/map.json" "200"
check "jitsi" "https://meet.1122.localhost" "200"
check "traefik" "https://traefik.1122.localhost/api/version" "200"
