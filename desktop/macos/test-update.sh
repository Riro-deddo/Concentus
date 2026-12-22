#!/bin/bash
# check.sh supplies its private workspace on a disposable Mac. The published
# application and its image are never modified, nor is there a test feed in the app.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && ${CONCENTUS_OFFLINE:-} == 1 && $(uname -s) == Darwin ]] || exit 2
stage=$1
version=$2
port=$3
[[ "$stage" == "$RUNNER_TEMP"/concentus.* && -f Concentus-macOS.dmg ]]
sourceApp="$stage/Installed Mac/Concentus.app"
node="$sourceApp/Contents/MacOS/node"
app="$stage/Update Fixture/Concentus.app"
data="$HOME/Library/Application Support/Concentus/Data"
mkdir "$stage/Update Fixture"
ditto "$sourceApp" "$app"
config="$app/Contents/Info.plist"
plutil -replace CFBundleVersion -string 0.0.1 "$config"
plutil -replace CFBundleShortVersionString -string 0.0.1 "$config"
resources="$app/Contents/Resources/app"
"$node" -e 'const fs=require("node:fs"),p=process.argv[1];fs.writeFileSync(p,JSON.stringify({...JSON.parse(fs.readFileSync(p)),version:"0.0.1"}))' "$resources/package.json"

# Emit the real handoff protocol only in the temporary prior-version copy.
# The service tests separately cover signature validation and network transfer.
cat >> "$resources/server/desktop.mjs" <<'NODE'

setTimeout(async () => {
  const {homedir} = await import('node:os')
  const {unlink} = await import('node:fs/promises')
  const fixture = join(homedir(), 'Library/Application Support/Concentus/Data/test-update.json')
  if (!existsSync(fixture)) return
  const message = await readFile(fixture, 'utf8')
  await unlink(fixture)
  process.stdout.write('UPDATE ' + message + '\n')
}, 4000)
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
  "$node" --input-type=module - "$data" "$image" "$version" "$pass" <<'NODE'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
const [dir, image, version, scenario] = process.argv.slice(2)
const updates = join(dir, 'updates')
mkdirSync(updates, { recursive:true, mode:0o700 })
const path = join(updates, randomUUID()+'.dmg')
copyFileSync(image, path)
const sha256 = scenario === 'corrupt' ? '0'.repeat(64) : createHash('sha256').update(readFileSync(path)).digest('hex')
writeFileSync(join(dir, 'test-update.json'), JSON.stringify({path,sha256,version}), {flag:'wx'})
NODE
  log="$stage/$pass.log"
  "$app/Contents/MacOS/Concentus" --desktop-update-smoke | tee "$log"
  expected=0.0.1
  case "$pass" in
    corrupt) grep -q 'Update refused' "$log" ;;
    rollback) grep -q 'Rollback health confirmed 0.0.1' "$log" ;;
    upgrade) grep -q "Update health confirmed $version" "$log"; expected=$version ;;
  esac
  [[ $(plutil -extract CFBundleShortVersionString raw "$config") == "$expected" ]]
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
