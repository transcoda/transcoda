#!/bin/sh
# Installs the second ffmpeg, the one Transcoda runs only to score VMAF (jellyfin-ffmpeg has no
# libvmaf; jellyfin-ffmpeg stays the encoder). It is a static GPL build from BtbN/FFmpeg-Builds on
# the release branch that matches jellyfin-ffmpeg, from a month-end release (daily ones are deleted
# after about two weeks), checked against the pinned SHA-256 of the archive for this architecture.
# Only the ffmpeg binary and the licence are kept; the VMAF models are built into libvmaf.
# docker/Dockerfile and e2e/Dockerfile both run it with the pins from docker/Dockerfile.
#
# Usage: install.sh <dest dir> <amd64|arm64> <amd64 pin> <arm64 pin> <branch>
#   a pin is <release tag>@sha256:<archive sha-256>; the branch is ffmpeg's major.minor (8.1).
set -eu
dest=$1 arch=$2 branch=$5
case "$arch" in
  amd64) build=linux64 pin=$3 ;;
  arm64) build=linuxarm64 pin=$4 ;;
  *) echo "install.sh: no VMAF ffmpeg build for $arch" >&2; exit 1 ;;
esac
tag=${pin%@sha256:*}
sum=${pin#*@sha256:}
echo "$sum" | grep -Eq '^[0-9a-f]{64}$'
base="https://github.com/BtbN/FFmpeg-Builds/releases/download/$tag"
tmp=$(mktemp -d)
# The archive's name carries the ffmpeg commit (ffmpeg-n8.1.3-27-g8dca1586f4-linux64-gpl-8.1.tar.xz),
# which the pin cannot know: it is read from the release's checksum list. The checksum that is
# trusted is the pinned one.
curl -fsSL --retry 3 "$base/checksums.sha256" -o "$tmp/sums"
escaped=$(echo "$branch" | sed 's/\./\\./g')
name=$(awk -v re="^ffmpeg-n${escaped}(\\\\.[0-9]+)*-[0-9]+-g[0-9a-f]+-${build}-gpl-${escaped}\\\\.tar\\\\.xz\$" \
  '$2 ~ re { print $2 }' "$tmp/sums")
if [ -z "$name" ] || [ "$(echo "$name" | wc -l)" -ne 1 ]; then
  echo "install.sh: release $tag has no single $build gpl $branch archive" >&2
  exit 1
fi
curl -fsSL --retry 3 "$base/$name" -o "$tmp/ffmpeg.tar.xz"
echo "$sum  $tmp/ffmpeg.tar.xz" | sha256sum -c -
mkdir -p "$dest"
tar -xJf "$tmp/ffmpeg.tar.xz" -C "$tmp" --strip-components=1 --wildcards '*/bin/ffmpeg' '*/LICENSE.txt'
install -m 0755 "$tmp/bin/ffmpeg" "$dest/ffmpeg"
install -m 0644 "$tmp/LICENSE.txt" "$dest/LICENSE.txt"
# What was installed, for the licence notice and for anyone looking inside the image.
echo "$tag $name" > "$dest/BUILD"
rm -rf "$tmp"
