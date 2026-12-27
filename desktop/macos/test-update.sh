#!/bin/bash
# check.sh supplies its private workspace on a disposable Mac. The published
# application and its image are never modified, nor is there a test feed in the app.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && ${CONCENTUS_OFFLINE:-} == 1 && $(uname -s) == Darwin ]] || exit 2
stage=$1
version=$2
port=$3
round=$4
previous=$5
out="$PWD"
probe="$out/../desktop/macos/update-probe.py"
[[ "$stage" == "$RUNNER_TEMP"/concentus.* && -f Concentus-macOS.dmg ]]
sourceApp="$stage/Installed Mac/Concentus.app"
node="$sourceApp/Contents/MacOS/node"
stage="$stage/round-$round"
mkdir "$stage"
app="$stage/Update Fixture/Concentus.app"
data="$HOME/Library/Application Support/Concentus/Data"
mkdir "$stage/Update Fixture"
if [[ $previous != 0.0.1 ]]; then
  mkdir "$stage/previous"
  hdiutil attach -readonly -nobrowse -mountpoint "$stage/previous" "$out/previous-$previous.dmg"
  trap 'hdiutil detach "$stage/previous" || true' EXIT
  codesign --verify --deep --strict --all-architectures "$stage/previous/Concentus.app"
  ditto "$stage/previous/Concentus.app" "$app"
  hdiutil detach "$stage/previous"
  trap - EXIT
else
  ditto "$sourceApp" "$app"
fi
config="$app/Contents/Info.plist"
resources="$app/Contents/Resources/app"
if [[ $previous != 0.0.1 ]]; then
  [[ $(plutil -extract CFBundleShortVersionString raw "$config") == "$previous" ]]
  [[ $("$node" -p 'require(process.argv[1]).version' "$resources/package.json") == "$previous" ]]
else
  plutil -replace CFBundleVersion -string "$previous" "$config"
  plutil -replace CFBundleShortVersionString -string "$previous" "$config"
  "$node" -e 'const fs=require("node:fs"),p=process.argv[1];fs.writeFileSync(p,JSON.stringify({...JSON.parse(fs.readFileSync(p)),version:"0.0.1"}))' "$resources/package.json"
fi
echo "Native update cycle $round from $previous to $version on $(uname -m)"

# Emit the real handoff protocol only in the temporary prior-version copy.
# The service tests separately cover signature validation and network transfer.
cat >> "$resources/server/desktop.mjs" <<'NODE'

// Test-only code, outside the distributed application. Restarts have no
// ticket. Check the exact PID before scheduling any timer or reading payloads.
const { homedir } = await import('node:os')
const { unlink, appendFile } = await import('node:fs/promises')
const profile = join(homedir(), 'Library/Application Support/Concentus/Data')
const owner = process.env.CONCENTUS_TEST_OWNER
const fixture = join(profile, 'handoff-' + owner + '-' + process.ppid)
await appendFile(join(profile, 'probe-processes'), process.ppid + ' ' + process.pid + '\n')
if (owner && existsSync(fixture)) {
  // Both versions load the authenticated client list on the first render.
  // Wait for that response instead of assuming the app booted in four seconds.
  const { channel } = await import('node:diagnostics_channel')
  const completed = channel('http.server.response.finish')
  let timer
  const timeout = setTimeout(() => process.exit(2), 45000)
  function ready({ request, response }) {
    if (request.method !== 'GET' || request.url !== '/api/clients' || response.statusCode !== 200) return
    completed.unsubscribe(ready)
    clearTimeout(timeout)
    timer = setTimeout(deliver, 1000)
  }
  completed.subscribe(ready)
  async function deliver() {
    if (closed) return
    const message = await readFile(fixture, 'utf8')
    if (closed) return
    await writeFile(join(profile, 'probe-' + owner), process.ppid + ' ' + process.pid, { flag: 'wx' })
    await unlink(fixture)
    if (!closed) process.stdout.write('UPDATE ' + message + '\n')
  }
  process.stdin.once('end', () => {
    clearTimeout(timeout)
    clearTimeout(timer)
    completed.unsubscribe(ready)
  })
} else if (process.env.GITHUB_ACTIONS === 'true') {
  // Hold a restored service open briefly after its listener closes.
  setTimeout(() => {}, 4100)
}
NODE
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"

# A validly packaged but unbootable candidate exercises the post-swap rollback.
bad="$stage/Broken/Concentus.app"
mkdir "$stage/Broken"
ditto "$sourceApp" "$bad"
echo 'process.exit(1)' > "$bad/Contents/Resources/app/server/desktop.mjs"
codesign --force --sign - --timestamp=none "$bad"
codesign --verify --deep --strict "$bad"
hdiutil create -volname Broken -srcfolder "$stage/Broken" -fs HFS+ -format UDZO "$stage/broken.dmg"

for pass in corrupt rollback upgrade; do
  image="$PWD/Concentus-macOS.dmg"
  if [[ $pass == rollback ]]; then image="$stage/broken.dmg"; fi
  "$node" --input-type=module - "$data" "$image" "$version" "$pass" "$previous" <<'NODE'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
const [dir, image, version, scenario, from] = process.argv.slice(2)
const updates = join(dir, 'updates')
mkdirSync(updates, { recursive:true, mode:0o700 })
const path = join(updates, randomUUID()+'.dmg')
copyFileSync(image, path)
const sha256 = scenario === 'corrupt' ? '0'.repeat(64) : createHash('sha256').update(readFileSync(path)).digest('hex')
writeFileSync(join(dir, 'probe-payload'), JSON.stringify({path,sha256,version}), {flag:'wx'})
// The smoke fixture emits the native request directly. Seed the pending
// service receipt normally created by createUpdates before that request.
if (scenario !== 'corrupt') {
  const id = randomUUID(), start = Date.now()
  writeFileSync(join(dir, 'probe-id'), id)
  writeFileSync(join(dir, 'update-health-v1.json'), JSON.stringify({
    id, from, version, platform: 'macos', result: 'pending', stage: 'restart', start, at: start,
  }))
}
NODE
  log="$stage/$pass.log"
  python3 "$probe" "$app/Contents/MacOS/Concentus" "$data/probe-payload" "$log" "$pass"
  expected=$previous
  case "$pass" in
    corrupt) grep -q 'Update refused' "$log" ;;
    rollback) grep -Fq "Rollback health confirmed $previous" "$log" ;;
    upgrade) grep -Fq "Update health confirmed $version" "$log"; expected=$version ;;
  esac
  if [[ $pass != corrupt ]]; then
    "$node" --input-type=module - "$data" "$pass" "$previous" "$version" <<'NODE'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const [dir, scenario, from, version] = process.argv.slice(2)
const receipt = JSON.parse(readFileSync(join(dir, 'update-health-v1.json'), 'utf8'))
assert.equal(receipt.id, readFileSync(join(dir, 'probe-id'), 'utf8'))
assert.equal(receipt.platform, 'macos')
assert.equal(receipt.from, from)
assert.equal(receipt.version, version)
assert.equal(receipt.result, scenario === 'rollback' ? 'restored' : 'installed')
console.log('Mac service startup receipt:', receipt.result)
NODE
  fi
  [[ $(plutil -extract CFBundleShortVersionString raw "$config") == "$expected" ]]
  [[ $("$node" -p 'require(process.argv[1]).version' "$resources/package.json") == "$expected" ]]
  [[ $(cat "$data/service-port") == "$port" ]]
  codesign --verify --deep --strict "$app"
  for _ in {1..30}; do
    if ! curl -s --max-time 1 "http://127.0.0.1:$port/" >/dev/null; then break; fi
    sleep 0.5
  done
  if curl -s --max-time 1 "http://127.0.0.1:$port/" >/dev/null; then
    echo 'Unexpected service after the update check' >&2
    exit 1
  fi
done
echo "Corrupt DMG rejected, failed launch rolled back, $version installed and profile retained on $(uname -m)."
