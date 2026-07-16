#!/usr/bin/env bash

jitsi_env_value() {
  local env_file="$1"
  local key="$2"
  local line
  line="$(grep -E "^${key}=" "$env_file" | tail -n 1 || true)"
  printf '%s' "${line#*=}"
}

jitsi_require_env() {
  local env_file="$1"
  local key="$2"
  if [[ -z "$(jitsi_env_value "$env_file" "$key")" ]]; then
    echo "Missing required Jitsi environment value: $key" >&2
    return 1
  fi
}

jitsi_validate_mode() {
  local env_file="$1"
  local private auth auth_type guests issuers audiences issuer

  private="$(jitsi_env_value "$env_file" JITSI_PRIVATE_MODE)"
  auth="$(jitsi_env_value "$env_file" JITSI_ENABLE_AUTH)"
  auth_type="$(jitsi_env_value "$env_file" JITSI_AUTH_TYPE)"
  guests="$(jitsi_env_value "$env_file" JITSI_ENABLE_GUESTS)"
  issuers="$(jitsi_env_value "$env_file" JWT_ACCEPTED_ISSUERS)"
  audiences="$(jitsi_env_value "$env_file" JWT_ACCEPTED_AUDIENCES)"
  issuer="$(jitsi_env_value "$env_file" JITSI_ISS)"

  case "$private" in
    true)
      [[ "$auth" == "1" && "$auth_type" == "jwt" && "$guests" == "0" ]] || {
        echo "Invalid private Jitsi mode: expected JITSI_ENABLE_AUTH=1, JITSI_AUTH_TYPE=jwt, JITSI_ENABLE_GUESTS=0." >&2
        return 1
      }
      jitsi_require_env "$env_file" JITSI_ISS
      jitsi_require_env "$env_file" SECRET_JITSI_KEY
      [[ ",$issuers," == *",$issuer,"* ]] || {
        echo "JWT_ACCEPTED_ISSUERS must contain JITSI_ISS." >&2
        return 1
      }
      [[ ",$audiences," == *",jitsi,"* ]] || {
        echo "JWT_ACCEPTED_AUDIENCES must contain jitsi." >&2
        return 1
      }
      ;;
    false)
      [[ "$auth" == "0" && "$auth_type" == "anonymous" && "$guests" == "1" ]] || {
        echo "Invalid anonymous Jitsi mode: expected JITSI_ENABLE_AUTH=0, JITSI_AUTH_TYPE=anonymous, JITSI_ENABLE_GUESTS=1." >&2
        return 1
      }
      ;;
    *)
      echo "JITSI_PRIVATE_MODE must be true or false." >&2
      return 1
      ;;
  esac
}
