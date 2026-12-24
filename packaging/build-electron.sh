#!/bin/bash
# Install the pinned Electron runtime and the packaged studio at the staging path.
set -euo pipefail
cd "$(dirname "$0")/.."
dest="${1:?Provide a staging destination}"
version=45.8.2
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) platform=linux-x64; sum=fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3;;
  Darwin:arm64) platform=darwin-arm64; sum=4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e;;
  *) echo "Unsupported desktop architecture" >&2; exit 1;;
esac
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cache="${VM_ELECTRON_CACHE:-target/electron-cache}"
mkdir -p "$cache"
zip="$cache/electron-v$version-$platform.zip"
verify() { [ -f "$1" ] && [ "$(shasum -a 256 "$1" | cut -d' ' -f1)" = "$sum" ]; }
if ! verify "$zip"; then
  curl -fsSL --retry 3 "https://github.com/electron/electron/releases/download/v$version/electron-v$version-$platform.zip" -o "$stage/runtime.zip"
  verify "$stage/runtime.zip" || { echo "Electron archive checksum mismatch" >&2; exit 1; }
  cp "$stage/runtime.zip" "$zip"
fi
mkdir -p "$dest"
if [ "$platform" = darwin-arm64 ]; then
  ditto -x -k "$zip" "$stage/electron"
  ditto "$stage/electron/Electron.app" "$dest"
  resources="$dest/Contents/Resources"
  for notice in LICENSE LICENSES.chromium.html; do
    if [ -f "$stage/electron/$notice" ]; then cp "$stage/electron/$notice" "$resources/$notice"; fi
  done
else
  unzip -qo "$zip" -d "$dest"
  chmod 4755 "$dest/chrome-sandbox"
  resources="$dest/resources"
fi
mkdir -p "$resources/app/web"
rm -f "$resources/default_app.asar"
install -m 644 desktop/*.cjs desktop/package.json "$resources/app/"
web="${VM_WEB_DIST:-target/web}"
test -f "$web/vendor/studio-dsp.wasm"
cp -R "$web/." "$resources/app/web/"
