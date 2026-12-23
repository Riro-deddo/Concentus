#!/bin/bash
# Run after npm run build on a Mac with Xcode. Keep the two CPU slices together.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
src=desktop/macos
source "$src/signing.sh"
mac_check_inputs
if [[ $(uname -s) != Darwin || ! -s dist/index.html ]]; then
  echo "Build the web UI with npm run build on macOS first." >&2
  exit 1
fi

version=$(node -p "require('./package.json').version")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Expected a three-part package version" >&2; exit 1; }
out="$PWD/desktop-dist"
mkdir -p "$out"
stage=$(mktemp -d "$out/.mac-build.XXXXXXXX")
trap 'mac_cleanup; rm -rf -- "$stage"' EXIT
app="$stage/image/Concentus.app"
bin="$app/Contents/MacOS"
resources="$app/Contents/Resources"
plist="$app/Contents/Info.plist"
mkdir -p "$bin" "$resources/app/server" "$resources/app/shared" "$resources/ThirdParty"
cp "$src/Info.plist" "$plist"
plutil -replace CFBundleShortVersionString -string "$version" "$plist"
plutil -replace CFBundleVersion -string "$version" "$plist"
plutil -lint "$plist"
minimum=$(plutil -extract LSMinimumSystemVersion raw "$plist")

# Stage only the runtime and distribution files, never the working tree or user profile.
for dir in server shared; do
  for file in "$dir"/*.mjs "$dir"/*.json; do
    if [[ -f "$file" && ! -L "$file" ]]; then
      cp "$file" "$resources/app/$dir/"
    fi
  done
done
cp -R dist "$resources/app/"
cp package.json "$resources/app/"
cp LICENSE THIRD_PARTY_NOTICES.md "$resources/"
mkdir "$stage/Concentus.iconset"
xcrun swift "$src/icon.swift" "$stage/Concentus.iconset" desktop/mark.png
iconutil -c icns "$stage/Concentus.iconset" -o "$resources/Concentus.icns"

# Pin both official archives. Extract only the binary and the corresponding license.
runtime=v24.24.0
fetch_node() {
  local name="node-$runtime-darwin-$1"
  local archive="$stage/$name.tar.gz"
  curl -fsSL --proto '=https' --retry 3 --max-time 180 \
    "https://nodejs.org/dist/$runtime/$name.tar.gz" -o "$archive"
  echo "$2  $archive" | shasum -a 256 --check
  tar -xzf "$archive" -C "$stage" "$name/bin/node" "$name/LICENSE"
}
fetch_node arm64 a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
fetch_node x64 584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272
cmp "$stage/node-$runtime-darwin-arm64/LICENSE" "$stage/node-$runtime-darwin-x64/LICENSE"
cp "$stage/node-$runtime-darwin-arm64/LICENSE" "$resources/ThirdParty/Node-LICENSE.txt"
xcrun lipo -create "$stage/node-$runtime-darwin-arm64/bin/node" \
  "$stage/node-$runtime-darwin-x64/bin/node" -output "$bin/node"

sdk=$(xcrun --sdk macosx --show-sdk-path)
# Compile the same fixed test script used by the Windows CI host. No external
# JavaScript file or command-line expression is accepted at runtime.
{
  printf 'let recoveryCheck = #"""\n'
  cat desktop/recovery-check.js
  printf '\n"""#\n'
} > "$stage/RecoveryCheck.swift"
for arch in arm64 x86_64; do
  xcrun swiftc -parse-as-library -swift-version 5 -O -sdk "$sdk" -target "$arch-apple-macosx$minimum" \
    -framework AppKit -framework WebKit "$src/main.swift" "$src/WindowLayout.swift" "$src/Browser.swift" "$src/Updates.swift" "$stage/RecoveryCheck.swift" \
    -o "$stage/Concentus-$arch"
done
xcrun lipo -create "$stage/Concentus-arm64" "$stage/Concentus-x86_64" -output "$bin/Concentus"
for file in "$bin/Concentus" "$bin/node"; do
  chmod 755 "$file"
  xcrun lipo "$file" -verify_arch arm64 x86_64
done

# Sign nested code first. Only Node needs executable JIT memory.
node_id=io.github.riro-deddo.Concentus.node
if [[ $mac_signing_mode == developer-id ]]; then
  mac_import_certificate release
  mac_sign --options runtime --identifier "$node_id" --entitlements "$src/node.entitlements" "$bin/node"
  mac_sign --options runtime "$app"
else
  codesign --force --sign - --timestamp=none --identifier "$node_id" "$bin/node"
  codesign --force --sign - --timestamp=none "$app"
fi
codesign --verify --all-architectures --deep --strict --verbose=2 "$app"
[[ $("$bin/node" --version) == "$runtime" ]] || { echo 'Bundled Node version mismatch' >&2; exit 1; }

ln -s /Applications "$stage/image/Applications"
dmg=Concentus-macOS.dmg
hdiutil create -volname Concentus -srcfolder "$stage/image" -fs HFS+ -format UDZO "$stage/$dmg"
if [[ $mac_signing_mode == developer-id ]]; then
  mac_sign "$stage/$dmg"
  mac_notarize "$stage/$dmg"
  mac_verify_image "$stage/$dmg"
fi
hdiutil verify "$stage/$dmg"
mv -f "$stage/$dmg" "$out/$dmg"
shasum -a 256 "$out/$dmg"
