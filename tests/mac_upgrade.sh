#!/bin/bash
# This test deliberately uses both application directories on a disposable runner.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${VM_RUNNER:-}" == github-hosted && "$(uname -s)" == Darwin ]]
user="$HOME/Applications"
app="$user/Voice Map.app"
shared="/Applications/Voice Map.app"
identifier=io.github.tihulu.voicemap
fixture() {
  local dir="$1" release="$2" id="${3:-$identifier}"
  [[ ! -e "$dir" && ! -L "$dir" ]]
  mkdir -p "$dir/Contents"
  local plist="$dir/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string $id" "$plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string $release" "$plist"
}
# Simulate main pointing past the last published release. The initial version
# check passes, but falling back must never replace a newer installed build.
probe=$(mktemp -d)
fixture "$probe/Applications/Voice Map.app" 99.0.0
if sed 's/^version=.*/version=100.0.0/' install.sh | HOME="$probe" sh -s -- --remove-old >"$probe/log" 2>&1; then
  echo "Unexpected downgrade during release fallback." >&2
  exit 1
fi
cat "$probe/log"
grep -Fq "Using published version" "$probe/log"
grep -Fq "Existing version is newer" "$probe/log"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$probe/Applications/Voice Map.app/Contents/Info.plist")" == 99.0.0 ]]

fixture "$app" 0.6.0
fixture "$shared" 0.4.0
fixture "$user/Voice Map 2.app" 0.5.0
fixture "$user/Voice Map newer.app" 99.0.0
fixture "$user/Voice Map other.app" 0.1.0 com.example.unrelated
ln -s "$user/Voice Map newer.app" "$user/Voice Map link.app"
data="$HOME/Library/Application Support/Voice Map"
mkdir -p "$data"
echo preserve > "$data/upgrade-test"
curl -fsSL --retry 3 "https://raw.githubusercontent.com/Tihulu/voice-map/$GITHUB_SHA/install.sh" | sh -s -- --remove-old
codesign --verify --deep --strict "$app"
expected="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
installed="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")"
[[ -n "$expected" && "$installed" == "$expected" ]]
echo "Verified installed Voice Map $installed after upgrading 0.6.0."
[[ ! -e "$shared" && ! -e "$user/Voice Map 2.app" ]]
[[ -d "$user/Voice Map newer.app" && -d "$user/Voice Map other.app" && -L "$user/Voice Map link.app" ]]
[[ "$(cat "$data/upgrade-test")" == preserve ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" == "$identifier" ]]
python3 tests/native_smoke.py "$app/Contents/MacOS/voice-map"
echo "Mac upgrade, duplicate cleanup, version and user data checks passed."
