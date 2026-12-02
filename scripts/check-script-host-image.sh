#!/bin/sh
# The script host's isolation inside the image (docs/dev/scripts.md, "Proof in the image"), with
# the shipped compose file's flags and a 512 MB memory limit:
#   sh scripts/check-script-host-image.sh                      # builds docker/Dockerfile first
#   sh scripts/check-script-host-image.sh <image> [<platform>] # an image that is already there
# `--check-script-host` drives real script hosts over the probe build of the host
# (apps/server/src/script-host/check.ts). It prints one JSON line; this checks the fields that
# matter again, so a check that stopped looking fails here too, and prints the RSS numbers.
# CI: script-host-image.yml on pull requests, docker.yml's sandbox job on the pushed image.
set -eu
cd "$(dirname "$0")/.."
image=${1:-}
platform=${2:-}
if [ -z "$image" ]; then
  image=transcoda:script-host-check
  docker build -q -f docker/Dockerfile -t "$image" . >/dev/null
fi
out=$(mktemp)
trap 'rm -f "$out"' EXIT
# shellcheck disable=SC2046 # --platform and its value are two arguments, or none
docker run --rm $([ -n "$platform" ] && echo --platform "$platform") \
  -e PUID=1234 -e PGID=1234 --memory=512m \
  --security-opt no-new-privileges:true --cap-drop ALL \
  --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add FSETID \
  --cap-add SETUID --cap-add SETGID --cap-add SETPCAP --cap-add KILL \
  --read-only --tmpfs /tmp --tmpfs /run/transcoda:mode=0755 --pids-limit 1024 \
  "$image" \
  node /app/server/main.js --check-script-host /app/server/fixtures/script-host-probe.js \
  >"$out" || { cat "$out"; exit 1; }
tail -n 1 "$out" | jq -c '{rss, recycle, heapLimitMb, watchdog, uids: [.hosts[].uid]}'
zero=0000000000000000
tail -n 1 "$out" | jq -e --arg zero "$zero" '
  .ok and .probes == 29 and .serverUid == 1234 and .spawnEnvKeys == ["NODE_ENV", "PATH"]
  and (.hosts | length) == 3
  and all(.hosts[]; .uid >= 65001 and .uid != 1234 and .probes > 0
    and .identity.capEff == $zero and .identity.capPrm == $zero and .identity.capAmb == $zero
    and .identity.noNewPrivs == 1 and .identity.nice >= 10 and .identity.oomScoreAdj == 1000)
  and .heapLimitMb <= 256
  and .runs == {okOutput: "yes", timeout: "timeout", memory: "memory",
    computeValues: "{\"gb\":2}", computeTimeout: "timeout", computeMemory: "memory"}
  and .recycle == {runs: 100, recycleAfter: 50, hosts: 2}
  and .rss.capMb == 256 and .rss.peakMb <= .rss.capMb * 0.85 and .rss.containerLimitMb > .rss.capMb
  and .watchdog.afterRunReplaced
  and (.watchdog.midRun | test("^memory: the script sandbox ran out of memory \\(rss [0-9]+ MB\\)$"))
' >/dev/null || { tail -n 1 "$out" | jq .; exit 1; }
echo "script host isolation: ok"
