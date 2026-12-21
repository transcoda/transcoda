# The one place the browser tests run for screenshots: the same Linux, fonts and Chromium locally
# and in CI, so a baseline made on one matches the other. scripts/e2e-docker.sh builds and runs it.
# Its tag moves with @playwright/test (Renovate groups them).
FROM mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199

# Node (the node_image build context), corepack (the corepack build context: docker/corepack's
# lockfile, as docker/Dockerfile installs it) and jellyfin-ffmpeg at the version docker/Dockerfile
# pins; the script passes them. Also the ffmpeg that only scores VMAF (the ffmpeg_vmaf build
# context: docker/ffmpeg-vmaf), with docker/Dockerfile's pins. And Convert Dolby Vision's tools:
# dovi_tool (the dovi_tool build context: docker/dovi-tool) at docker/Dockerfile's pins, and this
# Ubuntu's mkvtoolnix (the image pins Debian's, which this base cannot install). And the upscaling
# shaders (the shaders build context: docker/shaders) at docker/Dockerfile's pins.
ARG JELLYFIN_FFMPEG_VERSION
ARG TARGETARCH
ARG FFMPEG_VMAF_BRANCH
ARG FFMPEG_VMAF_AMD64
ARG FFMPEG_VMAF_ARM64
ARG DOVI_TOOL_AMD64
ARG DOVI_TOOL_ARM64
ARG FSRCNNX
ARG ANIME4K
COPY --from=ffmpeg_vmaf install.sh /tmp/install-ffmpeg-vmaf.sh
COPY --from=dovi_tool install.sh /tmp/install-dovi-tool.sh
COPY --from=shaders install.sh /tmp/install-shaders.sh
COPY --from=node_image /usr/local/bin/node /usr/local/bin/node
COPY --from=node_image /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --from=corepack package.json package-lock.json /opt/corepack/
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN set -eux; \
    ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    npm ci --prefix /opt/corepack --ignore-scripts --no-audit --no-fund; \
    ln -sf /opt/corepack/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack; \
    corepack enable; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg rsync unzip xz-utils; \
    # Jellyfin's repository key, trusted only when it is the one key with the pinned fingerprint
    # ("Jellyfin Team <team@jellyfin.org>"); keep it the same in docker/Dockerfile and e2e/Dockerfile.
    curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key -o /tmp/jellyfin.asc; \
    fpr="$(gpg --batch --show-keys --with-colons /tmp/jellyfin.asc \
      | awk -F: '$1 == "pub" { n++; want = 1; next } want && $1 == "fpr" { print $10; want = 0 } END { exit n != 1 }')"; \
    test "$fpr" = 4918AABC486CA052358D778D49023CD01DE21A7B; \
    gpg --batch --dearmor -o /usr/share/keyrings/jellyfin.gpg /tmp/jellyfin.asc; \
    rm /tmp/jellyfin.asc; \
    codename=$(. /etc/os-release && echo "$VERSION_CODENAME"); \
    echo "deb [signed-by=/usr/share/keyrings/jellyfin.gpg] https://repo.jellyfin.org/ubuntu $codename main" \
      > /etc/apt/sources.list.d/jellyfin.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends "jellyfin-ffmpeg8=${JELLYFIN_FFMPEG_VERSION%-*}-$codename" \
      mkvtoolnix; \
    sh /tmp/install-ffmpeg-vmaf.sh /usr/lib/transcoda/ffmpeg-vmaf "$TARGETARCH" \
      "$FFMPEG_VMAF_AMD64" "$FFMPEG_VMAF_ARM64" "$FFMPEG_VMAF_BRANCH"; \
    sh /tmp/install-dovi-tool.sh /usr/local/bin "$TARGETARCH" "$DOVI_TOOL_AMD64" "$DOVI_TOOL_ARM64"; \
    sh /tmp/install-shaders.sh /usr/share/transcoda/shaders "$FSRCNNX" "$ANIME4K"; \
    rm -rf /var/lib/apt/lists/* /tmp/install-ffmpeg-vmaf.sh /tmp/install-dovi-tool.sh \
      /tmp/install-shaders.sh
ENV PATH="/usr/lib/jellyfin-ffmpeg:${PATH}" \
    TRANSCODA_VMAF_FFMPEG_PATH=/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg \
    TRANSCODA_E2E_CONTAINER=1 \
    TRANSCODA_FIXTURE_FONT=/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf
# Runs as the calling user (the script passes -u): the copy, the store and corepack's cache are open.
RUN mkdir -p /work /pnpm-store && chmod 1777 /work /pnpm-store
ENV HOME=/tmp COREPACK_HOME=/pnpm-store/corepack
WORKDIR /work
