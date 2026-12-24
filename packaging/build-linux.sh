#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
binary="${1:-target/x86_64-unknown-linux-musl/release/voice-map}"
test -f "$binary"
mkdir -p dist
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
pkg="$stage/pkg"
mkdir -p "$pkg/DEBIAN" "$pkg/usr/bin" "$pkg/usr/lib/voice-map/engine" "$pkg/usr/share/applications" "$pkg/usr/share/icons/hicolor/scalable/apps" "$pkg/usr/share/doc/voice-map"
bash packaging/build-electron.sh "$pkg/usr/lib/voice-map/desktop"
install -m 755 "$binary" "$pkg/usr/bin/voice-map"
install -m 755 target/native-music/ace-synth target/native-music/ace-lm "$pkg/usr/lib/voice-map/engine/"
install -m 644 target/native-music/music-notices.txt "$pkg/usr/share/doc/voice-map/"
install -m 644 engine/*.py engine/*.txt "$pkg/usr/lib/voice-map/engine/"
install -m 755 engine/runtime.sh "$pkg/usr/lib/voice-map/engine/"
install -m 644 packaging/voice-map.desktop "$pkg/usr/share/applications/"
install -m 644 packaging/icon.svg "$pkg/usr/share/icons/hicolor/scalable/apps/voice-map.svg"
install -m 644 README.md "$pkg/usr/share/doc/voice-map/"
cat > "$pkg/DEBIAN/control" <<CONTROL
Package: voice-map
Version: $version
Architecture: amd64
Maintainer: Voice Map contributors
Depends: bash, curl, ca-certificates, ffmpeg, zenity, xdg-utils, libportaudio2, libseccomp2, libvulkan1, build-essential, libgtk-3-0t64 | libgtk-3-0, libnss3, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libdrm2, libgbm1, libxkbcommon0, libxss1, libasound2t64 | libasound2, libx11-xcb1, libxcomposite1, libxdamage1, libxrandr2, libcups2t64 | libcups2, libxfixes3, libatspi2.0-0t64 | libatspi2.0-0
Section: sound
Priority: optional
Description: Local voice and music production studio
 Split a recording by speaker, train RVC voices, and export timed stems and mixes.
CONTROL
dpkg-deb --root-owner-group --build "$pkg" "dist/voice-map_${version}_amd64.deb"
