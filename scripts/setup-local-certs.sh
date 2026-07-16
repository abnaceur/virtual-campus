#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERT_DIR="${CERT_DIR:-$ROOT_DIR/contrib/docker/certs}"
CERT_FILE="${CERT_FILE:-$CERT_DIR/dev-cert.pem}"
KEY_FILE="${KEY_FILE:-$CERT_DIR/dev-key.pem}"

LOCAL_HOSTS=(
  "1122.localhost"
  "*.1122.localhost"
  "workadventure.localhost"
  "*.workadventure.localhost"
  "localhost"
  "127.0.0.1"
  "::1"
)

SUDO=""
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  else
    echo "This script needs root permissions to install mkcert." >&2
    echo "Install sudo or run this script as root." >&2
    exit 1
  fi
fi

run_as_root() {
  if [[ -n "$SUDO" ]]; then
    sudo "$@"
  else
    "$@"
  fi
}

print_manual_install_help() {
  cat >&2 <<'EOF'
mkcert is required to create browser-trusted local HTTPS certificates.

Automatic installation failed. Install mkcert manually, then run this script again:
  Debian/Ubuntu:
    sudo apt-get update
    sudo apt-get install -y ca-certificates curl libnss3-tools
    curl -fsSL "https://dl.filippo.io/mkcert/latest?for=linux/amd64" -o /tmp/mkcert
    chmod +x /tmp/mkcert
    sudo mv /tmp/mkcert /usr/local/bin/mkcert

  macOS:
    brew install mkcert nss

  Other platforms:
    https://github.com/FiloSottile/mkcert
EOF
}

resolve_mkcert_target() {
  local os arch

  case "$(uname -s)" in
    Linux) os="linux" ;;
    Darwin) os="darwin" ;;
    *)
      echo "Unsupported OS: $(uname -s)" >&2
      return 1
      ;;
  esac

  case "$(uname -m)" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    armv7l|armv6l) arch="arm" ;;
    i386|i686) arch="386" ;;
    *)
      echo "Unsupported CPU architecture: $(uname -m)" >&2
      return 1
      ;;
  esac

  printf '%s/%s' "$os" "$arch"
}

install_mkcert_from_official_binary() {
  local target url tmp_file

  target="$(resolve_mkcert_target)"
  url="https://dl.filippo.io/mkcert/latest?for=$target"
  tmp_file="$(mktemp)"

  echo "Downloading mkcert from $url"

  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$tmp_file"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$tmp_file" "$url"
  else
    echo "curl or wget is required to download mkcert." >&2
    rm -f "$tmp_file"
    return 1
  fi

  chmod +x "$tmp_file"
  run_as_root mkdir -p /usr/local/bin
  run_as_root mv "$tmp_file" /usr/local/bin/mkcert
}

install_mkcert() {
  if command -v mkcert >/dev/null 2>&1; then
    return 0
  fi

  echo "mkcert was not found. Installing it now..."

  if [[ "$(uname -s)" == "Darwin" ]]; then
    if command -v brew >/dev/null 2>&1; then
      brew install mkcert nss
      return 0
    fi

    print_manual_install_help
    return 1
  fi

  if command -v apt-get >/dev/null 2>&1; then
    run_as_root apt-get update
    run_as_root apt-get install -y ca-certificates curl libnss3-tools

    if apt-cache show mkcert >/dev/null 2>&1; then
      run_as_root apt-get install -y mkcert
      return 0
    fi

    echo "mkcert is not available from the configured apt repositories. Falling back to the official binary."
    install_mkcert_from_official_binary
    return 0
  fi

  if command -v dnf >/dev/null 2>&1; then
    run_as_root dnf install -y mkcert nss-tools
    return 0
  fi

  if command -v pacman >/dev/null 2>&1; then
    run_as_root pacman -Sy --needed mkcert nss
    return 0
  fi

  install_mkcert_from_official_binary
}

if [[ -f "$CERT_FILE" && -f "$KEY_FILE" ]]; then
  exit 0
fi

install_mkcert || {
  print_manual_install_help
  exit 1
}

mkdir -p "$CERT_DIR"

mkcert -install
mkcert \
  -cert-file "$CERT_FILE" \
  -key-file "$KEY_FILE" \
  "${LOCAL_HOSTS[@]}"

cat <<EOF

Local HTTPS certificates created successfully.

Certificate: $CERT_FILE
Private key: $KEY_FILE

The certificate covers:
  ${LOCAL_HOSTS[*]}

The development Traefik service reads this certificate automatically.
EOF
