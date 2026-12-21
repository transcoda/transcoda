#!/bin/sh
# Installs the upscaling shaders Encode video runs with libplacebo on a Vulkan GPU (#468), each
# download checked against its pinned SHA-256. docker/Dockerfile and e2e/Dockerfile both run it
# with the pins from docker/Dockerfile. The files are data (GLSL in mpv's //!HOOK format), the same
# on every architecture.
#
# - FSRCNNX_x2_8-0-4-1.glsl: FSRCNNX (https://github.com/igv/FSRCNN-TensorFlow, the shader file is
#   LGPL-3.0-or-later), as released.
# - Anime4K_x2_M.glsl: Anime4K v4 (https://github.com/bloc97/Anime4K, MIT) Clamp_Highlights,
#   Restore_CNN_M and Upscale_CNN_x2_M in that order, one file because libplacebo's
#   custom_shader_path takes one.
#
# Usage: install.sh <dest dir> <fsrcnnx pin> <anime4k pin>
#   a pin is <release tag>@sha256:<sha-256 of the downloaded file>.
set -eu
dest=$1 fsrcnnx=$2 anime4k=$3
tag_of() { echo "${1%@sha256:*}"; }
sum_of() {
  s=${1#*@sha256:}
  echo "$s" | grep -Eq '^[0-9a-f]{64}$'
  echo "$s"
}
fetch() { # <url> <file> <sha-256>
  curl -fsSL --retry 3 "$1" -o "$2"
  echo "$3  $2" | sha256sum -c -
}
tmp=$(mktemp -d)
mkdir -p "$dest"

fetch "https://github.com/igv/FSRCNN-TensorFlow/releases/download/$(tag_of "$fsrcnnx")/FSRCNNX_x2_8-0-4-1.glsl" \
  "$tmp/FSRCNNX_x2_8-0-4-1.glsl" "$(sum_of "$fsrcnnx")"
install -m 0644 "$tmp/FSRCNNX_x2_8-0-4-1.glsl" "$dest/FSRCNNX_x2_8-0-4-1.glsl"

fetch "https://github.com/bloc97/Anime4K/releases/download/$(tag_of "$anime4k")/Anime4K_v4.0.zip" \
  "$tmp/anime4k.zip" "$(sum_of "$anime4k")"
mkdir "$tmp/anime4k"
unzip -q "$tmp/anime4k.zip" -d "$tmp/anime4k"
for f in Clamp_Highlights Restore_CNN_M Upscale_CNN_x2_M; do
  cat "$tmp/anime4k/Anime4K_$f.glsl"
  echo
done > "$tmp/Anime4K_x2_M.glsl"
install -m 0644 "$tmp/Anime4K_x2_M.glsl" "$dest/Anime4K_x2_M.glsl"

rm -rf "$tmp"
