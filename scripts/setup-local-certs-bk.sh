#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERT_DIR="$ROOT_DIR/contrib/docker/certs"
CERT_FILE="$CERT_DIR/dev-cert.pem"
KEY_FILE="$CERT_DIR/dev-key.pem"
CHECK_SCRIPT="$ROOT_DIR/scripts/check-local-certs.sh"

if ! command -v mkcert >/dev/null 2>&1; then
  cat >&2 <<'EOF'
mkcert is required to create browser-trusted local HTTPS certificates.

Install it, then run this script again:
  Debian/Ubuntu: sudo apt install mkcert libnss3-tools
  Fedora:        sudo dnf install mkcert nss-tools
  macOS:         brew install mkcert nss

See https://github.com/FiloSottile/mkcert for other platforms.
EOF
  exit 1
fi

mkdir -p "$CERT_DIR"

echo "Installing the mkcert local certificate authority in this user's trust store..."
mkcert -install

if [[ -f "$CERT_FILE" && -f "$KEY_FILE" ]] && "$CHECK_SCRIPT" >/dev/null 2>&1; then
  echo "Existing Traefik certificate is valid and signed by the installed mkcert authority."
  exit 0
fi

echo "Generating the Traefik development certificate..."
mkcert \
  -cert-file "$CERT_FILE" \
  -key-file "$KEY_FILE" \
  "*.1122.localhost" \
  "1122.localhost" \
  "localhost" \
  "127.0.0.1" \
  "::1"

chmod 644 "$CERT_FILE"
chmod 600 "$KEY_FILE"

echo "Generated browser-trusted local certificate:"
echo "  $CERT_FILE"
echo "  $KEY_FILE"
echo "Restart Traefik before testing HTTPS endpoints."
