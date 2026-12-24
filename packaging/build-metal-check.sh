#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest="${1:-target/native-music}"
mkdir -p "$dest"
xcrun clang -Os -arch arm64 -mmacosx-version-min=14.0 -fobjc-arc -Wall -Werror \
    -framework Foundation -framework Metal packaging/metal-check.m -o "$dest/vm-metal-check"
codesign --force --sign - "$dest/vm-metal-check"
