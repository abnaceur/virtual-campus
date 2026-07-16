#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/contrib/docker/.env.dev"
COMPOSE_FILES=(-f "$ROOT_DIR/contrib/docker/docker-compose.dev.yaml" -f "$ROOT_DIR/contrib/docker/docker-compose.host-gateway.yaml")
COMPOSE=(docker compose --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}")
JITSI_HOST="meet.1122.localhost"

# shellcheck source=scripts/lib/jitsi-env.sh
source "$ROOT_DIR/scripts/lib/jitsi-env.sh"

redact_config() {
  sed -E 's/(SECRET_JITSI_KEY|JWT_APP_SECRET|JICOFO_AUTH_PASSWORD|JVB_AUTH_PASSWORD): .+/\1: [redacted]/g'
}

"$ROOT_DIR/scripts/init-jitsi-dev-env.sh" >/dev/null
jitsi_validate_mode "$ENV_FILE"

"${COMPOSE[@]}" config | redact_config >/tmp/1122-jitsi-smoke-config.yaml
grep -q "$JITSI_HOST" /tmp/1122-jitsi-smoke-config.yaml
grep -q "JWT_APP_ID" /tmp/1122-jitsi-smoke-config.yaml
grep -q "JWT_ACCEPTED_AUDIENCES: jitsi" /tmp/1122-jitsi-smoke-config.yaml
grep -q 'published: "10000"' /tmp/1122-jitsi-smoke-config.yaml

for service in jitsi-web prosody jicofo jvb; do
  if ! "${COMPOSE[@]}" ps --status running --services | grep -qx "$service"; then
    echo "$service is not running." >&2
    exit 1
  fi
done

for _ in $(seq 1 40); do
  config_js="$(curl -ksS "https://$JITSI_HOST/config.js" || true)"
  if grep -q "$JITSI_HOST" <<<"$config_js"; then
    break
  fi
  sleep 3
done

config_js="$(curl -ksS "https://$JITSI_HOST/config.js")"
grep -q "$JITSI_HOST" <<<"$config_js"
curl -ksS -o /dev/null "https://$JITSI_HOST/http-bind" || true

back_iss="$("${COMPOSE[@]}" exec -T back printenv JITSI_ISS 2>/dev/null || true)"
back_secret="$("${COMPOSE[@]}" exec -T back printenv SECRET_JITSI_KEY 2>/dev/null || true)"
prosody_app_id="$("${COMPOSE[@]}" exec -T prosody printenv JWT_APP_ID 2>/dev/null || true)"
prosody_secret="$("${COMPOSE[@]}" exec -T prosody printenv JWT_APP_SECRET 2>/dev/null || true)"

[[ -n "$back_iss" && -n "$back_secret" ]] || {
  echo "Back is missing JITSI_ISS or SECRET_JITSI_KEY." >&2
  exit 1
}

[[ "$back_iss" == "$prosody_app_id" ]] || {
  echo "Back JITSI_ISS does not match Prosody JWT_APP_ID." >&2
  exit 1
}

[[ "$back_secret" == "$prosody_secret" ]] || {
  echo "Back signing secret does not match Prosody JWT validation secret." >&2
  exit 1
}

if ! "${COMPOSE[@]}" port --protocol udp jvb "$(jitsi_env_value "$ENV_FILE" JVB_PORT || echo 10000)" >/dev/null; then
  echo "JVB UDP port is not published." >&2
  exit 1
fi

recent_jitsi_logs="$("${COMPOSE[@]}" logs --tail=120 prosody jicofo jvb 2>/dev/null || true)"
if grep -Eiq 'not-authorized|Failed to connect/login|Failed to login' <<<"$recent_jitsi_logs"; then
  echo "Recent Jitsi logs contain authentication failures." >&2
  exit 1
fi

bridge_logs="$("${COMPOSE[@]}" logs --tail=1000 jvb jicofo 2>/dev/null || true)"
if ! grep -Eq 'Authenticated|Joined MUC|Added new videobridge|Added brewery instance' <<<"$bridge_logs"; then
  echo "JVB has not authenticated with Prosody or joined its brewery MUC." >&2
  exit 1
fi

echo "Jitsi smoke test passed for https://$JITSI_HOST."
