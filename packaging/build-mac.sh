#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
binary="${1:-target/aarch64-apple-darwin/release/voice-map}"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
app="$stage/mount/Voice Map.app"
bash packaging/build-electron.sh "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/engine" dist
install -m 755 "$binary" "$app/Contents/MacOS/voice-map"
bash packaging/build-metal-check.sh
install -m 755 target/native-music/vm-metal-check "$app/Contents/Resources/engine/"
install -m 755 target/native-music/ace-synth target/native-music/ace-lm "$app/Contents/Resources/engine/"
install -m 644 target/native-music/music-notices.txt "$app/Contents/Resources/"
codesign --force --sign - "$app/Contents/Resources/engine/ace-synth"
codesign --force --sign - "$app/Contents/Resources/engine/ace-lm"
install -m 644 engine/*.py engine/*.txt "$app/Contents/Resources/engine/"
install -m 755 engine/runtime.sh "$app/Contents/Resources/engine/"
mkdir "$stage/VoiceMap.iconset"
xcrun swift packaging/icon.swift "$stage/VoiceMap.iconset"
iconutil -c icns "$stage/VoiceMap.iconset" -o "$app/Contents/Resources/VoiceMap.icns"
plist="$app/Contents/Info.plist"
setkey() { /usr/libexec/PlistBuddy -c "Set :$1 $2" "$plist" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$1 string $2" "$plist"; }
setkey CFBundleIconFile VoiceMap.icns
setkey CFBundleName "Voice Map"
setkey CFBundleDisplayName "Voice Map"
setkey CFBundleIdentifier io.github.tihulu.voicemap
setkey CFBundleVersion "$version"
setkey CFBundleShortVersionString "$version"
setkey LSApplicationCategoryType public.app-category.music
setkey NSMicrophoneUsageDescription "Record a local take for voice mapping and narration."
setkey LSMinimumSystemVersion 14.0
# Keep Electron's original executable and helper layout. Sign the additional Rust binary.
codesign --force --sign - "$app/Contents/MacOS/voice-map"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
ln -s /Applications "$stage/mount/Applications"
hdiutil create -quiet -volname "Voice Map" -srcfolder "$stage/mount" -format UDZO -ov "dist/Voice-Map-${version}-arm64.dmg"
hdiutil verify "dist/Voice-Map-${version}-arm64.dmg"
