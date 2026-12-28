#!/usr/bin/env bash
# Download, verify and unpack the TTS model packs, then build the two Python environments.
# Everything goes under $ORBIT_BAKEOFF (default /tmp/orbit-bakeoff). Nothing outside it is written.
set -euo pipefail
root=${ORBIT_BAKEOFF:-/tmp/orbit-bakeoff}
here=$(cd "$(dirname "$0")" && pwd)
base=https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models
mkdir -p "$root/dl" "$root/models"
while IFS=$'\t' read -r name bytes sha; do
  dir="$root/models/$name"
  [ -d "$dir/$name" ] && continue
  tar_path="$root/dl/$name.tar.bz2"
  [ -f "$tar_path" ] || curl -sSL --fail -o "$tar_path" "$base/$name.tar.bz2"
  echo "$sha  $tar_path" | sha256sum -c - >/dev/null
  mkdir -p "$dir" && tar -xjf "$tar_path" -C "$dir"
  echo "ready $name"
done < "$here/assets.tsv"
# Skydocked's desktop app pins the sherpa-onnx C library at 1.13.8. 2.0.x dropped espeak-ng, so Kokoro would not match Skydocked.
venv="$root/venv-1.13.8"
[ -x "$venv/bin/python" ] || { uv venv -q --python 3.13 "$venv"; uv pip install -q --python "$venv/bin/python" "sherpa-onnx==1.13.8" numpy soundfile; }
