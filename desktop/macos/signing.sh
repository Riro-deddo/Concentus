#!/bin/bash
# Sourced by build.sh and check.sh, or invoked alone for the expiry check.
set +x
set -euo pipefail
# Do not pass signing inputs to compilers, downloads or the bundled runtime.
export -n MACOS_CERTIFICATE_BASE64 MACOS_CERTIFICATE_PASSWORD APPLE_TEAM_ID \
  APPLE_API_KEY_BASE64 APPLE_API_KEY_ID APPLE_API_ISSUER_ID

mac_signing_mode=${CONCENTUS_MACOS_SIGNING-adhoc}
mac_private=''
mac_keychain=''

mac_require() {
  local key
  for key in "$@"; do
    if [[ -z ${!key:-} ]]; then
      echo "Missing required signing input: $key" >&2
      return 2
    fi
  done
}

mac_require_certificate() {
  mac_require MACOS_CERTIFICATE_BASE64 MACOS_CERTIFICATE_PASSWORD APPLE_TEAM_ID || return 2
  [[ $APPLE_TEAM_ID =~ ^[A-Z0-9]{10}$ ]] || { echo "Invalid Apple team ID" >&2; return 2; }
}

mac_check_mode() {
  case "$mac_signing_mode" in
    adhoc|developer-id) ;;
    *) echo 'CONCENTUS_MACOS_SIGNING must be adhoc or developer-id' >&2; return 2 ;;
  esac
}

mac_check_inputs() {
  mac_check_mode || return 2
  if [[ $mac_signing_mode == developer-id ]]; then
    mac_require_certificate || return 2
    mac_require APPLE_API_KEY_BASE64 APPLE_API_KEY_ID APPLE_API_ISSUER_ID || return 2
  fi
}

mac_cleanup() {
  if [[ -n $mac_keychain ]]; then
    security delete-keychain "$mac_keychain" >/dev/null || echo 'Could not remove temporary keychain entry' >&2
  fi
  if [[ -n $mac_private ]]; then rm -rf -- "$mac_private"; fi
}

mac_import_certificate() {
  local pass pem
  mac_private=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/concentus-sign.XXXXXXXX")
  mac_keychain="$mac_private/signing.keychain-db"
  pass=$(openssl rand -hex 32)
  security create-keychain -p "$pass" "$mac_keychain"
  security set-keychain-settings -lut 3600 "$mac_keychain"
  security unlock-keychain -p "$pass" "$mac_keychain"
  printf '%s' "$MACOS_CERTIFICATE_BASE64" | base64 -D > "$mac_private/signing.p12"
  security import "$mac_private/signing.p12" -f pkcs12 -k "$mac_keychain" \
    -P "$MACOS_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
  unset MACOS_CERTIFICATE_BASE64 MACOS_CERTIFICATE_PASSWORD
  rm -f "$mac_private/signing.p12"
  security set-key-partition-list -S apple-tool:,apple: -k "$pass" "$mac_keychain" >/dev/null

  # Select exactly one valid Developer ID Application identity for the expected team.
  mac_identity=$(security find-identity -v -p codesigning "$mac_keychain" |
    awk -v team="$APPLE_TEAM_ID" '/"Developer ID Application: / && index($0, "(" team ")\"") { print $2 }')
  [[ $mac_identity =~ ^[A-Fa-f0-9]{40}$ ]] || { echo 'Expected one valid Developer ID Application identity for this team' >&2; exit 1; }
  pem="$mac_private/signing.pem"
  security find-certificate -a -c 'Developer ID Application:' -p "$mac_keychain" > "$pem"
  [[ $(grep -c 'BEGIN CERTIFICATE' "$pem") == 1 ]] || { echo 'Export a single signing identity' >&2; exit 1; }
  mac_check_expiry "$pem" "$1"
}

mac_check_expiry() {
  openssl x509 -in "$1" -noout -enddate
  if ! openssl x509 -in "$1" -noout -checkend 2592000; then
    echo '::warning::The Developer ID Application certificate expires within 30 days.'
    if [[ $2 == monitor ]]; then return 3; fi
  fi
}

mac_sign() {
  codesign --force --keychain "$mac_keychain" --sign "$mac_identity" --timestamp "$@"
}

mac_notarize() {
  local image="$1" response="$mac_private/notary.json" status
  printf '%s' "$APPLE_API_KEY_BASE64" | base64 -D > "$mac_private/AuthKey.p8"
  unset APPLE_API_KEY_BASE64
  xcrun notarytool submit "$image" --key "$mac_private/AuthKey.p8" \
    --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER_ID" --wait --output-format json > "$response" || return 1
  rm -f "$mac_private/AuthKey.p8"
  status=$(plutil -extract status raw "$response") || return 1
  echo "Apple notarization status: $status"
  if [[ $status != Accepted ]]; then
    echo 'Notarization failed. Check the Apple log for this submission ID.' >&2
    plutil -extract id raw "$response" >&2
    return 1
  fi
  xcrun stapler staple "$image"
}

mac_verify_image() {
  codesign --verify --strict --verbose=2 "$1"
  xcrun stapler validate "$1"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$1"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  [[ $# == 1 && ${1:-} == --check-certificate ]] || { echo 'Expected --check-certificate' >&2; exit 2; }
  mac_require_certificate
  [[ $(uname -s) == Darwin ]] || { echo 'Requires macOS' >&2; exit 2; }
  trap mac_cleanup EXIT
  mac_import_certificate monitor
fi
