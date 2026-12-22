#!/bin/bash
# Exercise release policy on a clean runner without certificates or Apple services.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
unset CONCENTUS_MACOS_SIGNING
inputs=(MACOS_CERTIFICATE_BASE64 MACOS_CERTIFICATE_PASSWORD APPLE_TEAM_ID
        APPLE_API_KEY_BASE64 APPLE_API_KEY_ID APPLE_API_ISSUER_ID)
unset "${inputs[@]}"
source desktop/macos/signing.sh
[[ $mac_signing_mode == adhoc ]]
mac_check_inputs

reject() {
  if "$@" >/dev/null 2>&1; then echo "Unexpected success of $1" >&2; exit 1; fi
}
mac_signing_mode=''
reject mac_check_inputs
mac_signing_mode=unrecognized
reject mac_check_inputs
mac_signing_mode=developer-id
mac_check_mode
reject mac_check_inputs
for key in "${inputs[@]}"; do export "$key=fixture"; done
export APPLE_TEAM_ID=ABCDE12345
CONCENTUS_MACOS_SIGNING=developer-id
source desktop/macos/signing.sh
mac_check_inputs
for key in "${inputs[@]}"; do
  if printenv "$key" >/dev/null; then echo "Unexpected exported input $key" >&2; exit 1; fi
  (unset "$key"; reject mac_check_inputs)
done
(APPLE_TEAM_ID=wrong; reject mac_check_inputs)

# An approaching renewal should notify maintainers without blocking the
# release while the certificate is still valid.
openssl() { [[ $* != *-checkend* ]]; }
mac_check_expiry dummy.pem release >/dev/null
rc=0
mac_check_expiry dummy.pem monitor >/dev/null || rc=$?
[[ $rc == 3 ]]

# Simulate Apple's report. A failed submission or an unaccepted status must
# stop the release even if notarytool itself returned exit code zero.
mac_private=$(mktemp -d)
trap mac_cleanup EXIT
base64() { cat; }
plutil() { echo "$result"; }
xcrun() {
  case "$1 $2" in
    'notarytool submit') return "$code" ;;
    'stapler staple') echo "$3" >> "$mac_private/stapled" ;;
    *) return 1 ;;
  esac
}
code=0
for result in Invalid 'In Progress' ''; do
  APPLE_API_KEY_BASE64=fixture
  reject mac_notarize example.dmg
done
result=Accepted
code=1
APPLE_API_KEY_BASE64=fixture
reject mac_notarize example.dmg
[[ ! -e "$mac_private/stapled" ]]
code=0
APPLE_API_KEY_BASE64=fixture
mac_notarize example.dmg
[[ $(cat "$mac_private/stapled") == example.dmg ]]
echo 'Signing configuration and notarization policy tests passed.'
