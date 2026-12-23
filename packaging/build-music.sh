#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
backend="${1:-cpu}"
dest="${2:-$PWD/target/native-music}"
cache="${VM_NATIVE_BUILD_CACHE:-$(mktemp -d)}"
if [ -z "${VM_NATIVE_BUILD_CACHE:-}" ]; then trap 'rm -rf "$cache"' EXIT; fi
mkdir -p "$cache/src/ggml" "$dest"
get() {
  local url="$1" file="$2" expected="$3" actual
  if [ ! -f "$file" ]; then curl -fsSL --retry 3 "$url" -o "$file.part"; mv "$file.part" "$file"; fi
  if command -v sha256sum >/dev/null; then actual="$(sha256sum "$file" | cut -d' ' -f1)"; else actual="$(shasum -a 256 "$file" | cut -d' ' -f1)"; fi
  [ "$actual" = "$expected" ] || { echo "Invalid checksum for $file" >&2; exit 1; }
}
get 'https://codeload.github.com/ServeurpersoCom/acestep.cpp/tar.gz/dea01b490beb0a58dfd6d4b8d37bfb8392236176' "$cache/ace.tgz" d6e11c8e698cca5015d125771267ee63477e25d1bd13121c070df064473e8093
get 'https://codeload.github.com/ServeurpersoCom/ggml/tar.gz/9b044a1dabb929ba14444fab3fdff5ddebe067ee' "$cache/ggml.tgz" e3f86f7a395835691648aa660bf9c3cb4b79f14d4a9cb978c3911d521be5fb60
tar -xzf "$cache/ace.tgz" --strip-components=1 -C "$cache/src"
tar -xzf "$cache/ggml.tgz" --strip-components=1 -C "$cache/src/ggml"
options=(-DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_BLAS=OFF -DGGML_METAL=OFF -DGGML_BUILD_TESTS=OFF -DGGML_BUILD_EXAMPLES=OFF -DCMAKE_SKIP_RPATH=ON)
case "$backend" in
 metal) options+=(-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0 -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DGGML_BLAS=ON -DGGML_BLAS_VENDOR=Apple);;
 vulkan)
    if [ -z "${VULKAN_SDK:-}" ]; then
      get 'https://sdk.lunarg.com/sdk/download/1.4.328.1/linux/vulkansdk-linux-x86_64-1.4.328.1.tar.xz' "$cache/vulkan.tar.xz" 241e75b56c91c0d210ed07a7c638ec05a3e5b0e4c66ba9f0ba0f102d823ad6bf
      mkdir -p "$cache/sdk";tar -xJf "$cache/vulkan.tar.xz" -C "$cache/sdk"
      export VULKAN_SDK="$cache/sdk/1.4.328.1/x86_64"
    fi
    export PATH="$VULKAN_SDK/bin:$PATH" LD_LIBRARY_PATH="$VULKAN_SDK/lib:${LD_LIBRARY_PATH:-}"
    options+=(-DGGML_VULKAN=ON "-DCMAKE_PREFIX_PATH=$VULKAN_SDK" "-DGGML_VULKAN_SPIRV_INCLUDE_DIR=$VULKAN_SDK/include" -DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++\ -static-libgcc);;
 cpu) ;;
 *) echo 'Choose metal, vulkan or cpu.' >&2;exit 1;;
esac
cmake -S "$cache/src" -B "$cache/build-$backend" "${options[@]}"
cmake --build "$cache/build-$backend" --config Release --target ace-synth ace-lm --parallel "${VM_BUILD_JOBS:-3}"
install -m 755 "$cache/build-$backend/ace-synth" "$cache/build-$backend/ace-lm" "$dest/"
{ cat "$cache/src/LICENSE" "$cache/src/ggml/LICENSE"; head -25 "$cache/src/vendor/yyjson/yyjson.h"; head -16 "$cache/src/vendor/minimp3/minimp3.h"; } > "$dest/music-notices.txt"
