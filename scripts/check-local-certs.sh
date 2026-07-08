#!/usr/bin/env bash
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERT_FILE="$ROOT_DIR/contrib/docker/certs/dev-cert.pem"
KEY_FILE="$ROOT_DIR/contrib/docker/certs/dev-key.pem"
FAILED=0

pass() {
  echo "PASS: $1"
}

fail() {
  echo "FAIL: $1" >&2
  FAILED=1
}

if [[ -f "$CERT_FILE" ]]; then
  pass "certificate exists at $CERT_FILE"
else
  fail "certificate is missing at $CERT_FILE"
fi

if [[ -f "$KEY_FILE" ]]; then
  pass "private key exists at $KEY_FILE"
else
  fail "private key is missing at $KEY_FILE"
fi

if ! command -v openssl >/dev/null 2>&1; then
  fail "openssl is required to inspect the certificate"
elif [[ -f "$CERT_FILE" ]]; then
  if openssl x509 -in "$CERT_FILE" -noout >/dev/null 2>&1; then
    pass "certificate is valid PEM"
    SUBJECT_ALT_NAMES="$(openssl x509 -in "$CERT_FILE" -noout -text 2>/dev/null)"
    if grep -Fq "DNS:front.1122.localhost" <<<"$SUBJECT_ALT_NAMES" || grep -Fq "DNS:*.1122.localhost" <<<"$SUBJECT_ALT_NAMES"; then
      pass "certificate covers front.1122.localhost"
    else
      fail "certificate does not cover front.1122.localhost"
    fi
    if grep -Fq "DNS:play.1122.localhost" <<<"$SUBJECT_ALT_NAMES" || grep -Fq "DNS:*.1122.localhost" <<<"$SUBJECT_ALT_NAMES"; then
      pass "certificate covers play.1122.localhost"
    else
      fail "certificate does not cover play.1122.localhost"
    fi
    if openssl x509 -in "$CERT_FILE" -noout -checkend 0 >/dev/null 2>&1; then
      pass "certificate is not expired"
    else
      fail "certificate is expired"
    fi
    if command -v mkcert >/dev/null 2>&1; then
      MKCERT_ROOT="$(mkcert -CAROOT 2>/dev/null)/rootCA.pem"
      if [[ -f "$MKCERT_ROOT" ]] && openssl verify -CAfile "$MKCERT_ROOT" "$CERT_FILE" >/dev/null 2>&1; then
        pass "certificate is signed by the installed mkcert authority"
      else
        fail "certificate is not signed by the installed mkcert authority; regenerate it"
      fi
    else
      echo "WARN: mkcert is unavailable, so local browser trust could not be verified." >&2
    fi
  else
    fail "certificate is not valid PEM"
  fi
fi

if (( FAILED )); then
  echo "Local certificate validation failed. Run ./scripts/setup-local-certs.sh from the repository." >&2
  exit 1
fi

echo "Local certificate validation passed."
