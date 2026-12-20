#!/bin/sh
# Installs dovi_tool (https://github.com/quietvoid/dovi_tool, MIT), which Convert Dolby Vision runs
# to rewrite Dolby Vision metadata: the static musl build of a release, checked against the pinned
# SHA-256 of the archive for this architecture. docker/Dockerfile and e2e/Dockerfile both run it
# with the pins from docker/Dockerfile.
#
# Usage: install.sh <dest dir> <amd64|arm64> <amd64 pin> <arm64 pin>
#   a pin is <release tag>@sha256:<archive sha-256>.
set -eu
dest=$1 arch=$2
case "$arch" in
  amd64) target=x86_64-unknown-linux-musl pin=$3 ;;
  arm64) target=aarch64-unknown-linux-musl pin=$4 ;;
  *) echo "install.sh: no dovi_tool build for $arch" >&2; exit 1 ;;
esac
tag=${pin%@sha256:*}
sum=${pin#*@sha256:}
echo "$sum" | grep -Eq '^[0-9a-f]{64}$'
tmp=$(mktemp -d)
curl -fsSL --retry 3 \
  "https://github.com/quietvoid/dovi_tool/releases/download/$tag/dovi_tool-$tag-$target.tar.gz" \
  -o "$tmp/dovi_tool.tar.gz"
echo "$sum  $tmp/dovi_tool.tar.gz" | sha256sum -c -
tar -xzf "$tmp/dovi_tool.tar.gz" -C "$tmp" ./dovi_tool
mkdir -p "$dest"
install -m 0755 "$tmp/dovi_tool" "$dest/dovi_tool"
rm -rf "$tmp"
