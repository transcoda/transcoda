# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Build from the repo root: docker build -f docker/Dockerfile -t transcoda:dev .

# Pinned by digest (multi-arch index) next to its tag; Renovate updates both together.
ARG NODE_IMAGE=node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f

# 1. Build the web UI and the server bundle on the build host's platform.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
# Node 26 no longer bundles corepack. It comes from npm through docker/corepack's lockfile
# (`npm ci`: version and hash pinned, Renovate updates both) and then provides the pnpm that
# package.json's packageManager names.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY docker/corepack/package.json docker/corepack/package-lock.json /opt/corepack/
RUN npm ci --prefix /opt/corepack --ignore-scripts --no-audit --no-fund \
 && ln -sf /opt/corepack/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/contract/package.json packages/contract/
COPY packages/sdk/package.json packages/sdk/
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY . .
# A release tag's build passes TRANSCODA_RELEASE=true (version 0.4.0); any other build reports
# <version>-dev+<commit> (see apps/server/src/platform/build-version.ts). .git is not in the context.
ARG TRANSCODA_RELEASE=false
ARG TRANSCODA_COMMIT=
# The fixtures flag also builds the sandbox denial plugin and the script host probe the image's CI
# jobs check. `pnpm notices` writes third-party.json and THIRD_PARTY_NOTICES.txt (fails on a
# licence outside the allow-list).
RUN TRANSCODA_BUILD_FIXTURES=1 TRANSCODA_RELEASE=${TRANSCODA_RELEASE} TRANSCODA_COMMIT=${TRANSCODA_COMMIT} \
    pnpm build && pnpm notices

# 2. Production node_modules for the server, resolved on the target platform.
#    better-sqlite3 ships prebuilt binaries, so no compiler is needed (allowBuilds stays false).
FROM ${NODE_IMAGE} AS deps
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY docker/corepack/package.json docker/corepack/package-lock.json /opt/corepack/
RUN npm ci --prefix /opt/corepack --ignore-scripts --no-audit --no-fund \
 && ln -sf /opt/corepack/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \
 && corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/contract/package.json packages/contract/
COPY packages/sdk/package.json packages/sdk/
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm deploy --prod --filter @transcoda/server /deploy \
 && cd /deploy/node_modules/.pnpm/better-sqlite3@*/node_modules/better-sqlite3 \
 && rm -rf deps src \
 && find prebuilds -type f ! -name "linux-$(node -p process.arch).node" -delete \
 && node -e "new (require('/deploy/node_modules/better-sqlite3'))(':memory:').prepare('select 1').get()"

# 3. The ffmpeg Transcoda runs only to score VMAF (jellyfin-ffmpeg has no libvmaf and stays the
#    encoder): docker/ffmpeg-vmaf/install.sh, downloaded on the build host for the target
#    architecture. Each pin is a BtbN/FFmpeg-Builds month-end release tag and the SHA-256 of that
#    architecture's archive; FFMPEG_VMAF_BRANCH is jellyfin-ffmpeg's major.minor and moves with it
#    by hand. Renovate updates tag and checksum together (renovate.json, "ffmpeg for VMAF").
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS ffmpeg-vmaf
ARG TARGETARCH
ARG FFMPEG_VMAF_BRANCH=8.1
ARG FFMPEG_VMAF_AMD64=autobuild-2026-11-30-12-45@sha256:3bd3f0fbc19de29dc1ab395ca8539cd4f202d6a95be6a7ff7a8e2ddb966f92da
ARG FFMPEG_VMAF_ARM64=autobuild-2026-11-30-12-45@sha256:ecc3b94e08441bbb1d1ed4e1d27c6000d8f8e7069a74661db639b8228fce6fdd
COPY docker/ffmpeg-vmaf/install.sh /tmp/install-ffmpeg-vmaf.sh
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl xz-utils; \
    sh /tmp/install-ffmpeg-vmaf.sh /out "$TARGETARCH" "$FFMPEG_VMAF_AMD64" "$FFMPEG_VMAF_ARM64" \
      "$FFMPEG_VMAF_BRANCH"

# 4. dovi_tool, which Convert Dolby Vision runs to rewrite Dolby Vision metadata:
#    docker/dovi-tool/install.sh, downloaded on the build host for the target architecture. Each
#    pin is a quietvoid/dovi_tool release tag and the SHA-256 of that architecture's archive (the
#    static musl build). Renovate updates tag and checksum together (renovate.json, "dovi_tool").
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS dovi-tool
ARG TARGETARCH
ARG DOVI_TOOL_AMD64=2.3.4@sha256:1844258e13c26607b32224bf1fa82b595d3b35949f5467405fda560daad32b3f
ARG DOVI_TOOL_ARM64=2.3.4@sha256:b4f22a7db56954efe4ed8d02276d0f991799e84602f3584711be6c9df950cb15
COPY docker/dovi-tool/install.sh /tmp/install-dovi-tool.sh
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl; \
    sh /tmp/install-dovi-tool.sh /out "$TARGETARCH" "$DOVI_TOOL_AMD64" "$DOVI_TOOL_ARM64"

# 5. The upscaling shaders Encode video runs with libplacebo on a Vulkan GPU:
#    docker/shaders/install.sh, downloaded on the build host (GLSL text, the same for every
#    architecture). Each pin is a release tag and the SHA-256 of the file it downloads: FSRCNNX's
#    shader file (LGPL-3.0-or-later) and Anime4K's release zip (MIT).
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS shaders
ARG FSRCNNX=1.1@sha256:e800dbc5c1c95185cc82216c597724533ff5f2880179f256eef600f03e8dc2ae
ARG ANIME4K=v4.0.1@sha256:139cd282086457c5adc79caf7b75b8b825091d71c9b54958c18745fea62d7ed7
COPY docker/shaders/install.sh /tmp/install-shaders.sh
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl unzip; \
    sh /tmp/install-shaders.sh /out "$FSRCNNX" "$ANIME4K"

# 6. Runtime image.
FROM ${NODE_IMAGE} AS runtime
ARG JELLYFIN_FFMPEG_VERSION=8.1.3-2-bookworm
# mkvmerge (MKVToolNix, GPL-2.0), which Convert Dolby Vision runs to put a converted stream back
# into Matroska: ffmpeg cannot time a raw HEVC stream with B-frames. Debian's package, from the
# bookworm security suite; Renovate updates it (renovate.json, "mkvtoolnix").
ARG MKVTOOLNIX_VERSION=74.0.0-1+deb12u1
LABEL org.opencontainers.image.title="Transcoda" \
      org.opencontainers.image.description="Node-based ffmpeg workflow runner" \
      org.opencontainers.image.source="https://github.com/transcoda/transcoda" \
      org.opencontainers.image.licenses="GPL-3.0"
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg tini procps; \
    # Jellyfin's repository key, trusted only when it is the one key with the pinned fingerprint
    # ("Jellyfin Team <team@jellyfin.org>"); keep it the same in docker/Dockerfile and e2e/Dockerfile.
    curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key -o /tmp/jellyfin.asc; \
    fpr="$(gpg --batch --show-keys --with-colons /tmp/jellyfin.asc \
      | awk -F: '$1 == "pub" { n++; want = 1; next } want && $1 == "fpr" { print $10; want = 0 } END { exit n != 1 }')"; \
    test "$fpr" = 4918AABC486CA052358D778D49023CD01DE21A7B; \
    gpg --batch --dearmor -o /usr/share/keyrings/jellyfin.gpg /tmp/jellyfin.asc; \
    rm /tmp/jellyfin.asc; \
    echo "deb [signed-by=/usr/share/keyrings/jellyfin.gpg] https://repo.jellyfin.org/debian bookworm main" \
      > /etc/apt/sources.list.d/jellyfin.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends "jellyfin-ffmpeg8=${JELLYFIN_FFMPEG_VERSION}" \
      "mkvtoolnix=${MKVTOOLNIX_VERSION}"; \
    # The libraries NVIDIA's Vulkan driver (libGLX_nvidia.so.0) and EGL driver load: libglvnd's
    # dispatch and EGL libraries and the X11 client libraries. The container toolkit mounts the
    # drivers themselves only with "graphics" in NVIDIA_DRIVER_CAPABILITIES; Intel and AMD need
    # none of this (jellyfin-ffmpeg brings Mesa). Not libglx0: it depends on Mesa's GL drivers and
    # LLVM (about 160 MB), and the Vulkan driver does not load it.
    apt-get install -y --no-install-recommends libglvnd0 libegl1 libx11-6 libxext6; \
    apt-get purge -y --auto-remove curl gnupg; \
    rm -rf /var/lib/apt/lists/*; \
    command -v setpriv; \
    # The base image's "node" user (uid 1000) would clash with the default PUID.
    userdel node; \
    # npm is not used at runtime (less attack surface; no size gain). Node 26 images no longer
    # carry corepack or yarn; the paths stay so an older base cannot bring them back.
    rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

WORKDIR /app
COPY --from=deps /deploy/package.json /app/package.json
COPY --from=deps /deploy/node_modules /app/node_modules
COPY --from=build /src/apps/server/dist/main.js /app/server/main.js
COPY --from=build /src/apps/server/dist/plugin-host.js /app/server/plugin-host.js
COPY --from=build /src/apps/server/dist/script-host.js /app/server/script-host.js
COPY --from=build /src/apps/server/dist/fixtures/denial-0.1.0.js /app/server/fixtures/denial.js
COPY --from=build /src/apps/server/dist/fixtures/script-host-probe.js /app/server/fixtures/script-host-probe.js
COPY --from=build /src/apps/web/dist /app/web
COPY --from=build /src/apps/server/third-party.json /src/apps/server/THIRD_PARTY_NOTICES.txt /app/
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/transcoda-entrypoint
COPY --from=ffmpeg-vmaf /out /usr/lib/transcoda/ffmpeg-vmaf
# The scoring ffmpeg must run here and have libvmaf; the server reports VMAF unavailable otherwise,
# but an image that ships without it is a broken build.
RUN /usr/lib/transcoda/ffmpeg-vmaf/ffmpeg -hide_banner -filters | grep -q ' libvmaf '
COPY --from=dovi-tool /out/dovi_tool /usr/local/bin/dovi_tool
COPY --from=shaders /out /usr/share/transcoda/shaders
# Where the Vulkan loader and libglvnd look for NVIDIA's driver; the files name its libraries,
# which the container toolkit mounts with "graphics" in NVIDIA_DRIVER_CAPABILITIES (README).
COPY docker/nvidia/nvidia_icd.json /etc/vulkan/icd.d/nvidia_icd.json
COPY docker/nvidia/10_nvidia.json /usr/share/glvnd/egl_vendor.d/10_nvidia.json
# Convert Dolby Vision needs both; the server reports it unavailable otherwise, but an image that
# ships without them is a broken build.
RUN dovi_tool --version && mkvmerge --version

# Optional build id (for example `--build-arg TRANSCODA_BUILD_ID=$(git rev-parse --short HEAD)`);
# a new one makes the server back up its database at start. Empty: it hashes /app/server/main.js.
ARG TRANSCODA_BUILD_ID=
ENV TRANSCODA_BUILD_ID=${TRANSCODA_BUILD_ID} \
    TRANSCODA_CONFIG_DIR=/config \
    TRANSCODA_TRANSCODE_DIR=/transcode \
    TRANSCODA_WEB_DIR=/app/web \
    TRANSCODA_FFMPEG_PATH=/usr/lib/jellyfin-ffmpeg/ffmpeg \
    TRANSCODA_VMAF_FFMPEG_PATH=/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg \
    NODE_ENV=production \
    PUID=1000 \
    PGID=1000 \
    PLUGIN_UID=65001 \
    PLUGIN_GID=65001 \
    UMASK=022

VOLUME ["/config", "/transcode"]
# /run/transcoda (plugin bundle staging) is expected to be a tmpfs mounted by compose; without
# one the entrypoint creates it on the writable layer.
EXPOSE 8080
# Probes TRANSCODA_HOST unless it is a wildcard (then 127.0.0.1). Host: localhost is always
# allowed by the host check, whatever address the server is bound to.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "const h=process.env.TRANSCODA_HOST;require('node:http').get({host:!h||h==='0.0.0.0'||h==='::'?'127.0.0.1':h,port:process.env.TRANSCODA_PORT||8080,path:'/api/v1/system/health',headers:{host:'localhost'},timeout:4000},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/transcoda-entrypoint"]
CMD ["node", "/app/server/main.js"]
