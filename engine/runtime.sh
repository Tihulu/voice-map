#!/bin/bash
set -eu
action="$1"
here="$(cd "$(dirname "$0")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
mkdir -p "$VM_DATA/runtime"
export UV_CACHE_DIR="$VM_DATA/runtime/uv-cache"
export UV_PYTHON_INSTALL_DIR="$VM_DATA/runtime/python"
export GRADIO_ANALYTICS_ENABLED=False HF_HUB_DISABLE_TELEMETRY=1 PYTHONUNBUFFERED=1 PYTORCH_ENABLE_MPS_FALLBACK=1
export TOKENIZERS_PARALLELISM=false DO_NOT_TRACK=1
export HF_HOME="$VM_DATA/runtime/huggingface"
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
uvbin="$(command -v uv || true)"
if [ -z "$uvbin" ]; then
    uvbin="$VM_DATA/runtime/bin/uv"
    if [ ! -x "$uvbin" ]; then
        echo "VM Yerel Python yöneticisi indiriliyor…"
        case "$(uname -s)-$(uname -m)" in
            Darwin-arm64) triple=aarch64-apple-darwin; checksum=4b69a4e366ec38cd5f305707de95e12951181c448679a00dce2a78868dfc9f5b;;
            Linux-x86_64) triple=x86_64-unknown-linux-gnu; checksum=0c6bab77a67a445dc849ed5e8ee8d3cb333b6e2eba863643ce1e228075f27943;;
            *) echo "Desteklenmeyen platform."; exit 1;;
        esac
        tmp="$(mktemp -d "$VM_DATA/runtime/bootstrap.XXXXXX")"
        trap 'rm -rf "$tmp"' EXIT
        curl -fsSL --retry 2 -o "$tmp/uv.tgz" "https://github.com/astral-sh/uv/releases/download/0.11.6/uv-$triple.tar.gz"
        if command -v sha256sum >/dev/null; then actual="$(sha256sum "$tmp/uv.tgz" | cut -d' ' -f1)"; else actual="$(shasum -a 256 "$tmp/uv.tgz" | cut -d' ' -f1)"; fi
        [ "$actual" = "$checksum" ] || { echo "uv indirmesi doğrulanamadı."; exit 1; }
        tar -xzf "$tmp/uv.tgz" -C "$tmp" "uv-$triple/uv"
        mkdir -p "$VM_DATA/runtime/bin"; mv "$tmp/uv-$triple/uv" "$uvbin"
        rm -rf "$tmp"; trap - EXIT
    fi
fi
case "$action" in
    train|map) flavor=rvc; py=3.12;;
    pixit) flavor=pixit; py=3.11;;
    split|collect|mix) flavor=audio; py=3.11;;
    search|detail|download|import) flavor=base; py=3.11;;
    *) echo "Geçersiz işlem"; exit 1;;
esac
kind=cpu
if [ "$(uname -s)" = Darwin ]; then kind=metal
elif command -v nvidia-smi >/dev/null && nvidia-smi -L >/dev/null 2>&1; then kind=cu128; fi
envdir="$VM_DATA/runtime/v2-$flavor-$kind"
if [ ! -f "$envdir/.ready" ]; then
    echo "VM $flavor motoru ilk kullanım için hazırlanıyor ($kind)…"
    if [ ! -x "$envdir/bin/python" ]; then "$uvbin" venv --python "$py" "$envdir"; fi
    pipcmd=("$uvbin" pip install --python "$envdir/bin/python")
    if [ "$flavor" = rvc ] || [ "$flavor" = pixit ]; then
        if [ "$flavor" = rvc ]; then ver=2.11.0; else ver=2.8.0; fi
        if [ "$kind" = metal ]; then
            "${pipcmd[@]}" "torch==$ver" "torchaudio==$ver"
        else
            "${pipcmd[@]}" --index "https://download.pytorch.org/whl/$kind" --default-index https://pypi.org/simple "torch==$ver+$kind" "torchaudio==$ver+$kind"
        fi
    fi
    case "$flavor" in
        audio) "${pipcmd[@]}" -r "$here/audio.txt";;
        pixit) "${pipcmd[@]}" -r "$here/audio.txt" -r "$here/pixit.txt";;
        rvc)
            "${pipcmd[@]}" -r "$here/rvc.txt"
            ;;
    esac
    touch "$envdir/.ready"
fi
if [ "$flavor" = pixit ]; then export TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD=1; fi
export PATH="$envdir/bin:$PATH"
if [ "$flavor" = rvc ]; then
    "$envdir/bin/python" "$here/setup_applio.py" </dev/null
fi
if [ "$flavor" != base ]; then
    # Provisioners receive no request body and do not open audio recordings.
    "$envdir/bin/python" "$here/assets.py" "$action" </dev/null
    exec "$envdir/bin/python" "$here/offline.py" "$envdir/bin/python" "$here/jobs.py" "$action"
fi
exec "$envdir/bin/python" "$here/jobs.py" "$action"
