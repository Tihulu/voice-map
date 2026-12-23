#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
binary="${1:-target/aarch64-apple-darwin/release/voice-map}"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
app="$stage/mount/Voice Map.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/engine" dist
install -m 755 "$binary" "$app/Contents/MacOS/voice-map"
install -m 755 target/native-music/ace-synth target/native-music/ace-lm "$app/Contents/Resources/engine/"
install -m 644 target/native-music/music-notices.txt "$app/Contents/Resources/"
codesign --force --sign - "$app/Contents/Resources/engine/ace-synth"
codesign --force --sign - "$app/Contents/Resources/engine/ace-lm"
install -m 644 engine/*.py engine/*.txt "$app/Contents/Resources/engine/"
install -m 755 engine/runtime.sh "$app/Contents/Resources/engine/"
mkdir "$stage/VoiceMap.iconset"
xcrun swift packaging/icon.swift "$stage/VoiceMap.iconset"
iconutil -c icns "$stage/VoiceMap.iconset" -o "$app/Contents/Resources/VoiceMap.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIconFile</key><string>VoiceMap.icns</string>
<key>CFBundleName</key><string>Voice Map</string>
<key>CFBundleDisplayName</key><string>Voice Map</string>
<key>CFBundleIdentifier</key><string>io.github.tihulu.voicemap</string>
<key>CFBundleVersion</key><string>$version</string><key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleExecutable</key><string>voice-map</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.music</string>
</dict></plist>
PLIST
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
ln -s /Applications "$stage/mount/Applications"
hdiutil create -quiet -volname "Voice Map" -srcfolder "$stage/mount" -format UDZO -ov "dist/Voice-Map-${version}-arm64.dmg"
hdiutil verify "dist/Voice-Map-${version}-arm64.dmg"
