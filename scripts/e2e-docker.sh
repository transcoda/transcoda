#!/bin/sh
# Runs the browser tests in e2e/Dockerfile's container, the way CI does. Screenshots compare against
# baselines made in that container, so update them here too:
#   pnpm e2e:docker                      # all specs
#   pnpm e2e:update                      # rewrite the screenshot baselines (e2e/__screenshots__)
#   pnpm e2e:docker e2e/3-visual.e2e.ts  # more Playwright arguments pass through
#   pnpm test:docker                     # the unit tests instead, with the fixtures, so the
#                                        # real-ffmpeg ones run against the image's jellyfin-ffmpeg
#   pnpm screenshots                     # the README screenshots (scripts/screenshots/take.ts)
#                                        # into docs/images
#   pnpm screenshots --highlights        # and the release highlights' screenshots into .changes/images
#   pnpm screenshots --highlights 0.11.0 # a released version's, into docs/releases/0.11.0
#   pnpm site:replay                     # the run the website replays (scripts/site-replay/record.ts)
#                                        # into apps/web/src/site/replay.json
# The repo is copied into the container (Linux node_modules, its own build); only the baselines and
# the reports come back, into e2e/__screenshots__ and .local/ (JSON reports in .local/nightly/).
set -eu
mode=e2e
if [ "${1:-}" = --unit ]; then mode=unit; shift; fi
if [ "${1:-}" = --screenshots ]; then mode=screenshots; shift; fi
if [ "${1:-}" = --site-replay ]; then mode=site-replay; shift; fi
# The showcase library lives in /media, so the job pages show a path like a real install's. The files are
# sparse, so the size only has to clear the free-space reserve before a replace.
media=; [ "$mode" = screenshots ] && media='--tmpfs /media:rw,exec,mode=1777,size=4t -e SHOWCASE_MEDIA=/media'
cd "$(dirname "$0")/.."
arg() { sed -n "s/^ARG $1=//p" docker/Dockerfile | head -n 1; }
node_image=$(arg NODE_IMAGE)
image=transcoda-e2e
# amd64 everywhere, as on the CI runner: Chromium draws text a little differently on arm64, and x265
# cannot build its thread pool there. On an Apple silicon Mac this runs under Rosetta.
platform=linux/amd64
# Emulated, the web tests' renders take about ten times as long, so --unit stretches their
# timeouts (apps/web/src/testing/timeout-scale.ts). A WEB_TEST_TIMEOUT_SCALE you set wins.
scale=1
if [ "$mode" = unit ]; then
  case "$(uname -m)" in arm64 | aarch64) scale=4 ;; esac
fi
scale=${WEB_TEST_TIMEOUT_SCALE:-$scale}
docker build -q --platform "$platform" -t "$image" -f e2e/Dockerfile \
  --build-context "node_image=docker-image://$node_image" \
  --build-context corepack=docker/corepack \
  --build-context ffmpeg_vmaf=docker/ffmpeg-vmaf \
  --build-context dovi_tool=docker/dovi-tool \
  --build-context shaders=docker/shaders \
  --build-arg "JELLYFIN_FFMPEG_VERSION=$(arg JELLYFIN_FFMPEG_VERSION)" \
  --build-arg "FFMPEG_VMAF_BRANCH=$(arg FFMPEG_VMAF_BRANCH)" \
  --build-arg "FFMPEG_VMAF_AMD64=$(arg FFMPEG_VMAF_AMD64)" \
  --build-arg "FFMPEG_VMAF_ARM64=$(arg FFMPEG_VMAF_ARM64)" \
  --build-arg "DOVI_TOOL_AMD64=$(arg DOVI_TOOL_AMD64)" \
  --build-arg "DOVI_TOOL_ARM64=$(arg DOVI_TOOL_ARM64)" \
  --build-arg "FSRCNNX=$(arg FSRCNNX)" \
  --build-arg "ANIME4K=$(arg ANIME4K)" \
  e2e >/dev/null

tty=; [ -t 1 ] && tty=-t
# SYS_NICE lets libx265 set its NUMA memory policy: without it, on a host with NUMA nodes (the CI
# runner) ffmpeg logs "set_mempolicy" and the job page gains a note the baselines do not have.
# shellcheck disable=SC2016,SC2086 # expanded inside the container; $media is several arguments
docker run --rm --platform "$platform" $tty --init -u "$(id -u):$(id -g)" --cap-add SYS_NICE --ipc=host -e CI -e GITHUB_ACTIONS -e FC_NUM_RUNS -e "WEB_TEST_TIMEOUT_SCALE=$scale" $media \
  -v "$PWD:/src" -v transcoda-e2e-pnpm-store:/pnpm-store \
  "$image" sh -euc '
    mkdir /work/repo && cd /work/repo
    rsync -a --exclude node_modules --exclude dist --exclude .local --exclude .git /src/ ./
    pnpm config set store-dir /pnpm-store >/dev/null
    pnpm install --frozen-lockfile --reporter=silent
    mode=$1; shift
    [ "$mode" = unit ] || pnpm build >/dev/null
    if [ "$mode" = site-replay ]; then
      pnpm exec tsx scripts/site-replay/record.ts "$@"
      cp apps/web/src/site/replay.json /src/apps/web/src/site/replay.json
      exit 0
    fi
    pnpm fixtures >/dev/null
    [ "$mode" = e2e ] && pnpm --filter @transcoda/web build:site >/dev/null
    if [ "$mode" = screenshots ]; then
      pnpm exec tsx scripts/screenshots/take.ts "$@"
      cp docs/images/*.png /src/docs/images/
      # With --highlights, the screenshots for the release highlights too.
      if [ -d .changes/images ]; then mkdir -p /src/.changes/images && cp .changes/images/*.png /src/.changes/images/; fi
      cp -R docs/releases/. /src/docs/releases/
      exit 0
    fi
    status=0
    if [ "$mode" = unit ]; then
      pnpm test --reporter=default --reporter=json --outputFile.json=.local/nightly/vitest.json "$@" \
        || status=$?
    else
      pnpm exec playwright test "$@" || status=$?
    fi
    mkdir -p /src/.local/nightly
    [ -d .local/nightly ] && cp -r .local/nightly/. /src/.local/nightly/
    [ "$mode" = unit ] && exit $status
    rm -rf /src/.local/e2e-report /src/.local/e2e-results
    [ -d .local/e2e-report ] && cp -r .local/e2e-report /src/.local/
    [ -d .local/e2e-results ] && cp -r .local/e2e-results /src/.local/
    [ -d e2e/__screenshots__ ] && rsync -a --delete e2e/__screenshots__/ /src/e2e/__screenshots__/
    exit $status
  ' e2e "$mode" "$@"
