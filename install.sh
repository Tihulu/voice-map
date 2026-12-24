#!/bin/sh
set -eu
version=0.6.0
base="https://github.com/Tihulu/voice-map/releases/download/v$version"
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) kind=linux; asset="voice-map_${version}_amd64.deb";;
  Darwin:arm64) kind=mac; asset="Voice-Map-${version}-arm64.dmg";;
  *) echo "Voice Map supports Debian/Ubuntu amd64 and Apple Silicon macOS." >&2; exit 1;;
esac
stage="$(mktemp -d)"
mount="$stage/mount"
cleanup() {
  if [ "$kind" = mac ] && [ -d "$mount/Voice Map.app" ]; then hdiutil detach "$mount" -quiet || true; fi
  rm -rf "$stage"
}
trap cleanup EXIT
curl -fsSL --retry 2 -o "$stage/$asset" "$base/$asset"
curl -fsSL --retry 2 -o "$stage/SHA256SUMS" "$base/SHA256SUMS"
expected="$(awk -v file="$asset" '$2==file {print $1}' "$stage/SHA256SUMS")"
[ -n "$expected" ] || { echo "Package checksum is missing." >&2; exit 1; }
if [ "$kind" = linux ]; then actual="$(sha256sum "$stage/$asset" | cut -d' ' -f1)"; else actual="$(shasum -a 256 "$stage/$asset" | cut -d' ' -f1)"; fi
[ "$expected" = "$actual" ] || { echo "Package checksum mismatch." >&2; exit 1; }
if [ "$kind" = linux ]; then
  command -v apt-get >/dev/null || { echo "The Linux installer requires apt-get." >&2; exit 1; }
  chmod 755 "$stage"; chmod 644 "$stage/$asset"
  as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi; }
  if ! apt-get -s install "$stage/$asset" >/dev/null 2>&1; then as_root apt-get update; fi
  as_root apt-get install -y "$stage/$asset"
  echo "Voice Map is installed. Open it from Applications or run voice-map."
else
  mkdir "$mount"
  hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mount" "$stage/$asset"
  codesign --verify --deep --strict "$mount/Voice Map.app"
  target="$HOME/Applications"; mkdir -p "$target"
  if [ -e "$target/Voice Map.app" ]; then
    id="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$target/Voice Map.app/Contents/Info.plist" 2>/dev/null || true)"
    [ "$id" = "io.github.tihulu.voicemap" ] || { echo "The target directory contains a different application." >&2; exit 1; }
  fi
  staged="$(mktemp -d "$target/.voice-map-setup.XXXXXX")"
  ditto "$mount/Voice Map.app" "$staged/Voice Map.app"
  if [ -d "$target/Voice Map.app" ]; then mv "$target/Voice Map.app" "$staged/previous.app"; fi
  if ! mv "$staged/Voice Map.app" "$target/Voice Map.app"; then
    if [ -d "$staged/previous.app" ]; then mv "$staged/previous.app" "$target/Voice Map.app"; fi
    exit 1
  fi
  rm -rf "$staged"
  echo "Installed at $target/Voice Map.app"
  open "$target/Voice Map.app"
fi
