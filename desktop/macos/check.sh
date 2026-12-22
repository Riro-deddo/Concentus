#!/bin/bash
# Run only on a disposable CI Mac with a fresh WebKit profile.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && $(uname -s) == Darwin ]] || exit 2
out="$PWD/desktop-dist"
stage=$(mktemp -d "$RUNNER_TEMP/concentus.XXXXXXXX")
mount="$stage/volume"
app="$stage/Installed Mac/Concentus.app"
mkdir -p "$mount" "$stage/Installed Mac"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$out/Concentus-macOS.dmg"
trap 'hdiutil detach "$mount" || true' EXIT
[[ $(readlink "$mount/Applications") == /Applications ]]
ditto "$mount/Concentus.app" "$app"
hdiutil detach "$mount"
trap - EXIT
codesign --verify --deep --strict --all-architectures --verbose=2 "$app"
bin="$app/Contents/MacOS"
for file in "$bin/node" "$bin/Concentus"; do
  lipo -archs "$file"
  lipo "$file" -verify_arch arm64 x86_64
done
expected=arm64
if [[ $(uname -m) == x86_64 ]]; then expected=x64; fi
[[ $("$bin/node" -p process.arch) == "$expected" ]]
[[ -s "$app/Contents/Resources/app/dist/index.html" ]]
[[ -s "$app/Contents/Resources/Concentus.icns" ]]
cd "$out"
export CONCENTUS_OFFLINE=1
for pass in first second; do
  args=(--desktop-smoke)
  if [[ $pass == second ]]; then args+=(--verify-relaunch); fi
  "$bin/Concentus" "${args[@]}" | tee "$pass.log"
  grep -q "Concentus WebKit OK" "$pass.log"
  [[ -s Concentus-Mac.png ]]
  port=$(cat "$HOME/Library/Application Support/Concentus/Data/service-port")
  if [[ $pass == first ]]; then saved=$port; else [[ $saved == "$port" ]]; fi
  if curl -s --max-time 2 "http://127.0.0.1:$port/" >/dev/null; then
    echo 'Unexpected service after closing the app' >&2
    exit 1
  fi
done
echo "Two native launches and shutdown checks passed on $(uname -m)."
