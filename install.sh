#!/bin/sh
set -eu
version=0.7.19
releases="https://github.com/Tihulu/voice-map/releases"
fail() { echo "$*" >&2; exit 1; }
remove_old=0
case "$#:${1:-}" in
  0:) ;;
  1:--remove-old) remove_old=1 ;;
  *) fail "Usage: sh install.sh [--remove-old]" ;;
esac
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) kind=linux; prefix=voice-map_; suffix=_amd64.deb;;
  Darwin:arm64|Darwin:x86_64)
    # A Terminal running under Rosetta reports x86_64 on an Apple Silicon Mac.
    [ "$(uname -m)" = arm64 ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] || fail "The full Mac edition needs Apple Silicon. For Intel Macs use the macos-x64 Portable ZIP from https://github.com/Tihulu/voice-map/releases or open https://tihulu.github.io/voice-map/"
    kind=mac; prefix=Voice-Map-; suffix=-arm64.dmg;;
  *) echo "This installer supports Debian/Ubuntu amd64 and Apple Silicon macOS. Find Portable builds at https://github.com/Tihulu/voice-map/releases or open https://tihulu.github.io/voice-map/" >&2; exit 1;;
esac

# The macOS installer accepts exactly one optional flag. Do not silently
# downgrade a newer installation or remove data in Application Support.
mac_value() {
  /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null
}
is_voice_map() {
  [ -d "$1" ] && [ ! -L "$1" ] &&
  [ ! -L "$1/Contents" ] && [ ! -L "$1/Contents/Info.plist" ] &&
  [ "$(mac_value "$1" CFBundleIdentifier)" = io.github.tihulu.voicemap ]
}
# Return 0 for an earlier release, 1 for the same version, 2 for a newer
# or unrecognized build. Compare components numerically, including 0.10.x.
compare_release() {
  awk -v old="$1" -v new="$version" 'BEGIN {
    if (old !~ /^[0-9]+[.][0-9]+[.][0-9]+$/) exit 2
    split(old, a, /[.]/); split(new, b, /[.]/)
    for (i = 1; i <= 3; i++) {
      if (a[i]+0 < b[i]+0) exit 0
      if (a[i]+0 > b[i]+0) exit 2
    }
    exit 1
  }'
}
validate_destination() {
  if [ -e "$app" ] || [ -L "$app" ]; then
    is_voice_map "$app" || fail "An unrelated application or link is at $app. Nothing was replaced."
    previous=$(mac_value "$app" CFBundleShortVersionString || true)
    compare_release "$previous" || [ "$?" = 1 ] || fail "Existing version is newer or unknown. Keeping $app."
  fi
  if pgrep -f '/Voice Map( [^/]*)?[.]app/Contents/MacOS/(Electron|voice-map)( |$)' >/dev/null 2>&1; then
    fail "Save your work, quit Voice Map with Command-Q and run the installer again."
  fi
}
verify_bundle() {
  is_voice_map "$1" &&
  [ "$(mac_value "$1" CFBundleShortVersionString)" = "$version" ] &&
  [ -x "$1/Contents/MacOS/voice-map" ] &&
  [ -x "$1/Contents/MacOS/Electron" ] &&
  codesign --verify --deep --strict "$1"
}
remove_old_copies() {
  failed=0
  for folder in "$target" /Applications; do
    for copy in "$folder/Voice Map.app" "$folder"/"Voice Map "*.app; do
      [ -d "$copy" ] || continue
      [ "$copy" -ef "$app" ] && continue
      is_voice_map "$copy" || continue
      old=$(mac_value "$copy" CFBundleShortVersionString || true)
      compare_release "$old" || continue
      # Keep removed bundles recoverable. Only move to a fresh destination.
      trash="$HOME/.Trash"
      if [ ! -L "$trash" ] && mkdir -p "$trash" &&
         bin=$(mktemp -d "$trash/Voice Map $old.XXXXXX") &&
         mv "$copy" "$bin/Voice Map.app"; then
        echo "Moved Voice Map $old to the Trash from $copy"
      else
        echo "Could not move $copy to the Trash. Remove it in Finder." >&2
        failed=1
      fi
    done
  done
  return "$failed"
}
install_mac() {
  mkdir "$mount"
  hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mount" "$stage/$asset"
  mounted=1
  verify_bundle "$mount/Voice Map.app" || fail "The disk image does not contain the expected signed app."
  mkdir -p "$target"
  staged=$(mktemp -d "$target/.voice-map-setup.XXXXXX")
  ditto "$mount/Voice Map.app" "$staged/Voice Map.app"
  verify_bundle "$staged/Voice Map.app" || fail "The staged app failed verification."
  validate_destination
  if [ -d "$app" ]; then mv "$app" "$staged/previous.app"; fi
  switching=1
  mv "$staged/Voice Map.app" "$app"
  verify_bundle "$app" || fail "The installed app failed verification."
  open "$app" || fail "macOS could not open Voice Map."
  committed=1
  echo "Installed Voice Map $version at $app"
  if [ "$remove_old" = 1 ]; then remove_old_copies; fi
}

if [ "$kind" = mac ]; then
  target="${HOME:?}/Applications"
  app="$target/Voice Map.app"
  validate_destination
elif [ "$remove_old" = 1 ]; then
  fail "--remove-old is for macOS. Debian upgrades the existing package automatically."
fi
stage=$(mktemp -d)
mount="$stage/mount"
mounted=0
staged=
committed=0
switching=0
cleanup() {
  if [ -n "$staged" ]; then
    if [ "$switching" = 1 ] && [ "$committed" = 0 ] && [ ! -d "$staged/Voice Map.app" ]; then
      if [ -d "$app" ]; then
        mv "$app" "$staged/Voice Map.app" || { echo "Check $staged for the previous installation." >&2; return 1; }
      fi
    fi
    if [ "$committed" = 0 ] && [ -d "$staged/previous.app" ]; then
      mv "$staged/previous.app" "$app" || { echo "Restore the previous app from $staged/previous.app" >&2; return 1; }
      echo "Restored the previous installation." >&2
    fi
    rm -rf "$staged"
  fi
  if [ "$mounted" = 1 ] || [ -d "$mount/Voice Map.app" ]; then
    hdiutil detach "$mount" -quiet || { echo "Could not eject $mount." >&2; return 1; }
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# main can advance while GitHub Actions is still building the next release.
# Only a missing release manifest permits fallback. Never retry a bad checksum
# against another version, or mix a moving download URL with a pinned digest.
sums="$stage/SHA256SUMS"
status=$(curl -sSL --retry 2 -o "$sums" -w '%{http_code}' "$releases/download/v$version/SHA256SUMS") ||
  fail "Could not download checksums for Voice Map $version."
case "$status" in
  200) ;;
  404)
    curl -fsSL --retry 2 -o "$sums" "$releases/latest/download/SHA256SUMS" ||
      fail "Could not download the latest Voice Map checksums. Try again later."
    [ -s "$sums" ] || fail "No published Voice Map checksums found."
    published=$(awk -v pre="$prefix" -v post="$suffix" '
      index($2, pre) == 1 && substr($2, length($2)-length(post)+1) == post {
        v = substr($2, length(pre)+1, length($2)-length(pre)-length(post))
        count++
      }
      END { if (count != 1 || v !~ /^[0-9]+[.][0-9]+[.][0-9]+$/) exit 1; print v }
    ' "$sums") || fail "Cannot identify a unique published Voice Map package."
    echo "Voice Map $version is unavailable. Using published version $published." >&2
    version=$published
    if [ "$kind" = mac ]; then validate_destination; fi
    ;;
  *) fail "Could not download checksums for Voice Map $version (HTTP $status)." ;;
esac
asset="$prefix$version$suffix"
[ -s "$sums" ] || fail "No Voice Map checksums found."
expected=$(awk -v file="$asset" '
  $2 == file { count++; hash = $1 }
  END { if (count != 1 || length(hash) != 64 || hash !~ /^[0-9a-f]+$/) exit 1; print hash }
' "$sums") || fail "Package checksum is missing or invalid for $asset."
curl -fsSL --retry 2 -o "$stage/$asset" "$releases/download/v$version/$asset" ||
  fail "Could not download $asset. Try again later."
if [ "$kind" = linux ]; then actual="$(sha256sum "$stage/$asset" | cut -d' ' -f1)"; else actual="$(shasum -a 256 "$stage/$asset" | cut -d' ' -f1)"; fi
[ "$expected" = "$actual" ] || { echo "Package checksum mismatch." >&2; exit 1; }
if [ "$kind" = linux ]; then
  command -v apt-get >/dev/null || { echo "This installer requires apt-get. Use the linux-x64 Portable archive on other distributions." >&2; exit 1; }
  chmod 755 "$stage"; chmod 644 "$stage/$asset"
  as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi; }
  if ! apt-get -s install "$stage/$asset" >/dev/null 2>&1; then as_root apt-get update; fi
  as_root apt-get install -y "$stage/$asset"
  echo "Voice Map is installed. Open it from Applications or run voice-map."
else
  install_mac
fi
