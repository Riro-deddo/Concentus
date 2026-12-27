#!/bin/bash
# Run only on a disposable CI Mac with a fresh WebKit profile.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && $(uname -s) == Darwin ]] || exit 2
source desktop/macos/signing.sh
mac_check_mode
out="$PWD/desktop-dist"
if [[ $mac_signing_mode == developer-id ]]; then
  mac_verify_image "$out/Concentus-macOS.dmg"
fi
stage=$(mktemp -d "$RUNNER_TEMP/concentus.XXXXXXXX")
xcrun swiftc -parse-as-library desktop/macos/WindowLayout.swift desktop/macos/WindowLayoutCheck.swift -o "$stage/layout-check"
"$stage/layout-check"
xcrun swiftc -parse-as-library -swift-version 5 desktop/macos/Updates.swift desktop/macos/UpdateDeadlineCheck.swift -o "$stage/deadlines"
"$stage/deadlines"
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
if [[ $mac_signing_mode == developer-id ]]; then
  spctl --assess --type execute --verbose=2 "$app"
fi
bin="$app/Contents/MacOS"
for file in "$bin/node" "$bin/Concentus"; do
  lipo -archs "$file"
  lipo "$file" -verify_arch arm64 x86_64
done
expected=arm64
if [[ $(uname -m) == x86_64 ]]; then expected=x64; fi
[[ $("$bin/node" -p process.arch) == "$expected" ]]
[[ -s "$app/Contents/Resources/app/dist/index.html" ]]
[[ -s "$app/Contents/Resources/THIRD_PARTY_NOTICES.md" ]]
assets="$app/Contents/Resources/app/dist/assets"
for file in "$assets"/{ocrCore.js,ocrText.js,pdfText.js,chi_sim.traineddata,eng.traineddata,Adobe-GB1-UCS2.bcmap} \
            "$assets"/{extractAttachment,officeText,pdfText}-*.js; do
  [[ -s "$file" ]] || { echo "Missing attachment reader: $(basename "$file")" >&2; exit 1; }
done
echo 'Offline attachment readers and language assets present in the installed Mac client.'
for file in "$assets"/ApiSettings-*.js; do
  [[ -s "$file" ]] || { echo "Missing API settings UI"; exit 1; }
done
cmp public/mark.svg "$app/Contents/Resources/app/dist/mark.svg"
[[ $(plutil -extract CFBundleIconFile raw "$app/Contents/Info.plist") == Concentus.icns ]]
iconutil -c iconset "$app/Contents/Resources/Concentus.icns" -o "$stage/installed.iconset"
xcrun swift desktop/macos/icon.swift "$stage/installed.iconset" desktop/mark.png --verify
version=$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")
[[ "$version" == "$("$bin/node" -p "require('./package.json').version")" ]]

if [[ -n ${GITHUB_OUTPUT:-} ]]; then printf 'app=%s\n' "$app" >> "$GITHUB_OUTPUT"; fi

# Run API, workspace, draft and updater tests with the bundled runtime.
# Keep fixtures outside the signed app. API tests use loopback or in-memory fixtures.
resources="$app/Contents/Resources/app"
mkdir "$stage/test" "$stage/scripts"
cp scripts/update-feed.mjs "$stage/scripts/"
cp test/api-*.test.mjs test/board*.test.mjs test/workspace*.test.mjs test/*budget*.test.mjs test/cli-verified.test.mjs test/update-resume.test.mjs \
  test/ip-*.test.mjs test/privacy-review.test.mjs test/browser-quote.test.mjs test/task-materials.test.mjs test/task-concurrency.test.mjs test/draft-cache.test.mjs test/desktop-updates.test.mjs test/review-trace.test.mjs \
  test/history-retention.test.mjs test/history-archive.test.mjs test/release-health.test.mjs test/client-diagnostics.test.mjs test/client-refresh.test.mjs test/client-setup.test.mjs \
  test/team-checkpoint.test.mjs test/relay-checkpoint.test.mjs "$stage/test/"
ln -s "$resources/server" "$stage/server"
ln -s "$resources/shared" "$stage/shared"
echo "Checking installed Concentus $version workspace on $(uname -m)"
(cd "$stage" && "$bin/node" --test --test-reporter=spec test/*.test.mjs)
# Independent processes can replace the file between path and handle checks.
# Every pass must succeed. Run against the installed app, with a fresh store each time.
(
  cd "$stage"
  for pass in {1..25}; do
    "$bin/node" --test --test-name-pattern='concurrent polling readers|polling retries|disappearing board' \
      test/board-store.test.mjs > "$stage/board-polling.log" || {
      cat "$stage/board-polling.log"
      exit 1
    }
  done
  echo "Board polling and replacement checks passed 25/25 on $expected."
)
"$bin/node" desktop/client-check.mjs "$resources" "$out/CLI fixture"

cd "$out"
export CONCENTUS_OFFLINE=1
# A second origin on the isolated runner, entirely separate from the app.
"$bin/node" --input-type=module - "$stage/browser-port" <<'NODE' &
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
const server = createServer((request, response) => {
  response.writeHead(200, {'content-type': 'text/html; charset=utf-8'})
  response.end('<title>Preview</title><p>Review spacing: &lt;paper&gt; &amp; text.</p><input type=password>')
})
server.listen(0, '127.0.0.1', () => writeFileSync(process.argv[2], String(server.address().port)))
NODE
preview=$!
trap 'kill "$preview" 2>/dev/null || true' EXIT
for _ in {1..100}; do [[ ! -s "$stage/browser-port" ]] || break; sleep 0.1; done
export CONCENTUS_PREVIEW_CHECK_PORT=$(cat "$stage/browser-port")
mkdir 'Project A' 'Project B'
for pass in first second third; do
  args=(--desktop-smoke --verify-recovery)
  if [[ $pass != first ]]; then args+=(--verify-relaunch); fi
  if [[ $pass == third ]]; then args+=(--verify-final); fi
  PATH="$out/CLI fixture:$PATH" "$bin/Concentus" "${args[@]}" | tee "$pass.log"
  grep -q "Concentus WebKit OK" "$pass.log"
  if [[ $pass == first ]]; then
    grep -q 'WebKit preview and selection check passed' "$pass.log"
    grep -q 'WebKit login refresh 20/20 ' "$pass.log"
    [[ $(grep -c '^2$' 'CLI fixture/smoke-status') == 1 ]]
    [[ $(grep -c '^0$' 'CLI fixture/smoke-status') -ge 20 ]]
    grep -q 'WebKit verified client sign-in and refresh' "$pass.log"
    grep -q 'WebKit saved notes and interrupted a running demo' "$pass.log"
  elif [[ $pass == second ]]; then
    grep -q 'WebKit repaired the stale mirror' "$pass.log"
  else
    grep -q 'WebKit resumed a saved task and verified project memory' "$pass.log"
  fi
  [[ -s Concentus-Mac.png ]]
  port=$(cat "$HOME/Library/Application Support/Concentus/Data/service-port")
  if [[ $pass == first ]]; then saved=$port; else [[ $saved == "$port" ]]; fi
  if curl -s --max-time 2 "http://127.0.0.1:$port/" >/dev/null; then
    echo 'Unexpected service after closing the app' >&2
    exit 1
  fi
done
kill "$preview"
trap - EXIT
unset CONCENTUS_PREVIEW_CHECK_PORT
[[ -z $(find 'Project A' 'Project B' -mindepth 1 -print) ]]
echo "Three native launches and shutdown checks passed on $(uname -m)."
# Keep the older migration cases and also exercise the immediately preceding
# release. Pin all images before any mount. No test fixture goes into the DMG.
previous_release() {
  local tag=$1 digest=$2 image="previous-$1.dmg"
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 100 --retry-max-time 130 \
    "https://github.com/Riro-deddo/Concentus/releases/download/v$tag/Concentus-macOS.dmg" -o "$image"
  printf '%s  %s\n' "$digest" "$image" | shasum -a 256 -c -
}
previous_release 0.31.1 159b50b689706437eb736d97cf7329f96d6b125f9ba467f33d7ce80e778ab32a
previous_release 0.33.11 10436bd7b6cf86ee3cd2efa4b58932db466789fa0ae08eaf7f21bb8c8e0cd279
previous_release 0.33.12 98cad85590bb3ef7b19e4fb2118a0ed6f96f7be1092a5e9a620096928816fc1d
previous_release 0.33.13 cfd279ae057f26d5f4a760a52b24c3b2546f884267d3f87d2c82a88ed325b1ab
previous_release 0.33.14 ab08d48496d22f3630881a413518bb697a08f27b912fc230f8d5c90c0cdbf92f
previous_release 0.33.15 0153f14bb7f3116660ed06c26fd985e464a790fa89182874db3d982f9cedba40
previous_release 0.33.16 c13a34dd911a6465a3c0ec82d9a026d87db2432150ffc8143543521567fbec03
round=0
for previous in 0.0.1 0.0.1 0.31.1 0.33.11 0.33.12 0.33.13 0.33.14 0.33.15 0.33.16; do
  round=$((round + 1))
  python3 - "$out/../desktop/macos/test-update.sh" "$stage" "$version" "$saved" "$round" "$previous" <<'PY'
import os, signal, subprocess, sys
check = subprocess.Popen(['bash', *sys.argv[1:]], start_new_session=True)
try:
    sys.exit(check.wait(timeout=480))
except subprocess.TimeoutExpired:
    os.killpg(check.pid, signal.SIGKILL)
    raise
PY
done
