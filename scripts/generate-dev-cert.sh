#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERT_DIR="$ROOT_DIR/contrib/docker/certs"
CERT_FILE="$CERT_DIR/dev-cert.pem"
KEY_FILE="$CERT_DIR/dev-key.pem"

if [[ -f "$CERT_FILE" && -f "$KEY_FILE" ]]; then
  exit 0
fi

if [[ "${ALLOW_UNTRUSTED_DEV_CERT:-false}" != "true" ]]; then
  "$ROOT_DIR/scripts/setup-local-certs.sh"
  exit 0
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is required to generate the local development TLS certificate."
  exit 1
fi

mkdir -p "$CERT_DIR"

openssl req \
  -x509 \
  -nodes \
  -newkey rsa:2048 \
  -sha256 \
  -days 3650 \
  -keyout "$KEY_FILE" \
  -out "$CERT_FILE" \
  -subj "/CN=*.1122.localhost" \
  -addext "subjectAltName=DNS:1122.localhost,DNS:*.1122.localhost,DNS:localhost,IP:127.0.0.1,IP:::1"

chmod 600 "$KEY_FILE"
chmod 644 "$CERT_FILE"

cat <<EOF
WARNING: Generated an untrusted local TLS certificate at $CERT_FILE.
Browser iframe camera and microphone permissions may fail until the certificate is trusted.
Run scripts/setup-local-certs.sh with mkcert for the trusted development certificate.
EOF
