#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
TEMPLATE_FILE="$ROOT_DIR/contrib/docker/.env.dev.template"

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is required to initialize local Jitsi secrets." >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  cp "$TEMPLATE_FILE" "$ENV_FILE"
fi

chmod 600 "$ENV_FILE" 2>/dev/null || true

get_env_value() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)"
  printf '%s' "${line#*=}"
}

set_env_value() {
  local key="$1"
  local value="$2"

  if grep -qE "^${key}=" "$ENV_FILE"; then
    sed -i.bak -E "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
    rm -f "$ENV_FILE.bak"
  else
    printf '\n%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

ensure_value() {
  local key="$1"
  local value="$2"
  local current
  current="$(get_env_value "$key")"
  if [[ -z "$current" ]]; then
    set_env_value "$key" "$value"
  fi
}

ensure_secret() {
  local key="$1"
  local current
  current="$(get_env_value "$key")"
  if [[ -z "$current" || "$current" == dev-*password ]]; then
    set_env_value "$key" "$(openssl rand -hex 32)"
  fi
}

ensure_value JITSI_URL meet.1122.localhost
ensure_value JITSI_PUBLIC_URL https://meet.1122.localhost
ensure_value JITSI_PRIVATE_MODE true
ensure_value JITSI_ENABLE_AUTH 1
ensure_value JITSI_AUTH_TYPE jwt
ensure_value JITSI_ENABLE_GUESTS 0
ensure_value JITSI_ISS 1122-virtual-campus
ensure_value JWT_ACCEPTED_ISSUERS 1122-virtual-campus
ensure_value JWT_ACCEPTED_AUDIENCES jitsi
ensure_value JWT_ALLOW_EMPTY 0
ensure_value JITSI_IMAGE_REPO ghcr.io/jitsi
ensure_value JITSI_IMAGE_VERSION stable-10978
ensure_value JVB_PORT 10000
ensure_value JVB_ADVERTISE_IPS 127.0.0.1
ensure_value JVB_DISABLE_STUN 1
ensure_value JVB_STUN_SERVERS ""
ensure_value TZ Asia/Dubai

if [[ "$(get_env_value TZ)" == "UTC" ]]; then
  set_env_value TZ Asia/Dubai
fi

ensure_secret SECRET_JITSI_KEY
ensure_secret JICOFO_AUTH_PASSWORD
ensure_secret JVB_AUTH_PASSWORD

if [[ "$(get_env_value JITSI_IMAGE_REPO)" == "ghcr.io/jitsi" && "$(get_env_value JITSI_IMAGE_VERSION)" == "stable-10978" ]]; then
  set_env_value JITSI_IMAGE_REPO jitsi
fi

echo "Local Jitsi development environment is initialized."
