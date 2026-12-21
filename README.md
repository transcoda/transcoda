<p align="center">
  <img src="docs/images/logo.svg" alt="" width="72">
</p>

<h1 align="center">Transcoda</h1>

<p align="center">
  <strong>Clean up your media library with workflows you can see.</strong><br>
  Shrink videos, fix files that won't play, keep only the languages you watch.<br>
  Built on ffmpeg, safe by default, one Docker container.
</p>

<p align="center">
  <a href="https://github.com/transcoda/transcoda/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/transcoda/transcoda?sort=semver&label=release"></a>
  <a href="https://github.com/transcoda/transcoda/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/transcoda/transcoda/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/transcoda/transcoda"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/transcoda/transcoda/badge"></a>
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-blue"></a>
</p>

![The workflow editor with the Save space example: its Start here note explains the workflow, above Library input, Already HEVC?, Encode video and Encode audio](docs/images/editor.png)

## Why Transcoda

A media library collects mess: files three times bigger than they need to be, audio in five languages you never use, subtitles that won't show, a format your TV refuses to play. Fixing it by hand is a pile of ffmpeg commands. Fixing it with a script means trusting it with every file you own.

Transcoda gives you a visual editor to build the fix once, shows you exactly what it would do to a file before it touches anything, and then works through your library on its own, checking every result before it replaces an original.

## Features

- **Workflows you can see.** Drag nodes onto a canvas and wire them up: conditions ("is it HEVC?", "has a German audio track?", "already been through this workflow?"), actions (encode, keep languages, set default tracks, reorder, remux) and finish steps. Notes on the canvas explain what a workflow does, and shared values let one list of languages feed every node that needs it. When no condition fits, a Script node runs a few lines of JavaScript of your own, in a sandbox, written in a full-size code editor that suggests the file's facts as you type ([details](docs/script-node.md)).
- **Try before anything changes.** A dry run on one file encodes it for real, verifies it and measures the saving, but writes nothing to your library. Play or download the result from the job page. When a file went the wrong way, open its job in the editor: the file stays pinned, so you change the workflow and dry run that same file again. When it looks right, activate that version of the workflow; saving never changes what runs.
- **Safe by default.** Every file is rewritten at most once. The result is checked (duration, streams, a decode test) before it replaces the original, a Quality gate can keep the original when the result scores too low on VMAF, the original goes to a recycle folder, and a crash halfway through never leaves a broken file behind. Add an Approval step and nothing is replaced until you approve the result on the job page.
- **Uses your GPU.** NVIDIA (NVENC) and Intel (Quick Sync) encoders are detected and used automatically, with a software fallback if a hardware encode fails. AMD GPUs can encode through VA-API when you choose a VA-API encoder in Encode video; that path is new and not yet checked on real AMD hardware, so `auto` does not pick it.
- **Pictures resized and cleaned up.** Encode video can scale 4K down to 1080p, upscale old SD video to 1080p with an optional denoise first (Lanczos on the CPU, or FSRCNNX and Anime4K shaders on a GPU), deinterlace interlaced video and crop black bars, found on its own or set by hand. Instead of a fixed quality it can aim at a VMAF score: it tries a few settings on short samples of each file and encodes with the smallest one that still looks right ([details](docs/encode-video.md)).
- **Dolby Vision that plays.** Convert Dolby Vision turns UHD Blu-ray profile 7 into profile 8.1, which far more TVs and players show, without encoding the picture again; players without Dolby Vision still get HDR10. Files with a full enhancement layer are left alone unless you choose to drop it ([details](docs/dolby-vision.md)).
- **Watch it work.** The Jobs page shows what's running, how much space you've saved each day and how busy the encoder is. Each job draws the path the file took through the workflow, and you can step through it node by node to see what each one got, decided and passed on.
- **Titles and posters.** The Jobs list shows each show or movie by its title, with a poster, read from the `.nfo` and `poster.jpg` files next to the file; without them it works the title out from the file name.
- **Works with your stack.** Official plugins for Sonarr, Radarr, Jellyfin, Plex, Emby, Bazarr, Seerr, TMDB, ntfy, Discord and Slack: branch on a show's original language, rescan after a file changes, get a push when a job is done. Plugins are signed and run sandboxed. [More plugins →](https://github.com/transcoda/transcoda-plugins)
- **Automate it.** New files in a library are queued on their own: Transcoda watches the folder and checks it every 15 minutes (a network share that another machine writes to sends no notice, so it waits for that check). Scan a library in one click, let the queue run only in the hours you choose, or start a workflow from a webhook. A REST API (`/api/v1`, OpenAPI at `/api/openapi.json`) and an [MCP server](docs/mcp.md) let scripts and AI assistants check jobs and build workflows; activating a workflow always stays with a person.

## How it compares

|  | **Transcoda** | Tdarr | Unmanic | FileFlows |
| --- | --- | --- | --- | --- |
| Visual workflow editor | ✅ | ✅ | ➖ ordered plugin list | ✅ |
| Dry run on one file: plan, result to play, nothing replaced | ✅ | ➖ "Require review" step | ❌ | ❌ |
| Result checked before it replaces the original | ✅ always: duration, streams, decode test · VMAF quality gate | ➖ steps you add | ➖ quality audit only | ➖ steps you add |
| Original kept in a recycle folder, restore in one click | ✅ | ❌ | ➖ copy via plugin | ➖ keep-original option |
| Approve each result before it's replaced | ✅ | ✅ | ❌ | ➖ via review folder |
| Keep or remove tracks by language, set defaults | ✅ | ✅ | ➖ no default flag | ✅ |
| Detects damaged source files | ✅ | ✅ | ❌ | ➖ |
| GPU encoding | NVIDIA, Intel · AMD via VA-API, opt-in, not yet checked on hardware | NVIDIA, Intel, AMD, Apple | NVIDIA, Intel, VA-API | NVIDIA, Intel, AMD, Apple |
| Several machines share the work | ❌ [planned](https://github.com/transcoda/transcoda/issues/239) | ✅ 5 free | ✅ 3 free | 💲 paid |
| Media servers | Jellyfin, Plex, Emby | Plex | Jellyfin, Plex | Jellyfin, Plex, Emby |
| Notifications | Discord, ntfy, Slack, webhook · Apprise: [plugin](docs/plugins.md#apprise), from the next plugins release | Apprise, webhook; Discord paid | Discord, Pushbullet | Apprise, Discord, email, Telegram, … |
| Plugins signed and sandboxed | ✅ | not documented | not documented | not documented |
| Prometheus metrics | ✅ | ❌ | ❌ | not documented |
| REST API · MCP server for AI assistants | ✅ · ✅ | ✅ · community | ✅ · ❌ | ✅ · ❌ |
| Login | users with roles, invite links, single sign-on (OpenID Connect) | users, roles, SSO | none; use a proxy | 💲 paid |
| Runs on | Docker | Docker, Windows, macOS, Linux | Docker, pip, Windows, macOS | Docker, Windows, macOS, Linux |
| Licence · price | GPL-3.0 · free, everything included | closed · free, Pro from $49.99/yr | GPL-3.0 · free, supporter tier | closed · free, from $59.99/yr |

All four watch folders, run in set hours, keep the original when the result isn't smaller enough, and work with Sonarr and Radarr. Also planned: image subtitles to text ([#345](https://github.com/transcoda/transcoda/issues/345)).

<sub>Checked 28 Nov 2026 against Tdarr 3.10, Unmanic 0.4.1 and FileFlows 26.11; sources for every cell in [docs/comparison.md](docs/comparison.md). Something wrong or out of date? [Open an issue](https://github.com/transcoda/transcoda/issues/new/choose).</sub>

## Start from an example

New workflows can start from a ready-made example (Workflows → Examples). Each one opens with a note that says what it does and what to change.

| Example | What it does |
| --- | --- |
| **Save space** | Re-encodes video that isn't HEVC yet and keeps the result only if it's at least 15% smaller. |
| **Play everywhere** | Re-encodes only the files your devices can't play, and adds a stereo audio track when needed. |
| **Keep my languages** | Keeps the audio and subtitle languages you list, removes duplicates and sets the defaults. No re-encoding, so it's quick. |

More in [`examples/workflows`](examples/workflows).

## Screenshots

| | |
| --- | --- |
| ![Jobs page: a week of space saved, files done and video processed, then the latest jobs: one waiting for approval, a test-encode dry run, a 4K movie replaced (10.5 GB to 4.47 GB), a file that could not be read](docs/images/jobs.png) | ![A replaced 4K movie: 10.5 GB to 4.47 GB (-57%), and before and after per track: H.264 to HEVC, audio and subtitles kept](docs/images/job.png) |
| **Jobs**: what was saved this week, and every job's outcome. | **Job**: the result, and before and after per track. |
| ![The path a job took through its workflow, on the graph, stopped at Encode video with the tracks it got, its settings and its decision](docs/images/job-path.png) | ![A test-encode dry run on a movie: it would replace 6.62 GB with 2.71 GB (-59%), with the audio tracks it keeps](docs/images/dry-run.png) |
| **Path taken**: step through the graph and see why. | **Dry run**: encode and measure for real, change nothing. |
| ![A result waiting for approval: 12.1 GB to 5.31 GB, with Approve and Reject, and before and after per track](docs/images/approval.png) | ![A movie library's statistics: 45 files, 83.8 GB saved, and a likely saving of 43.3 to 54.8 GB if Save space ran on the rest](docs/images/library-stats.png) |
| **Approval**: a person says yes before the original goes. | **Statistics**: what a library holds, and what it would still save. |
| ![The Plugins page with the official catalog: Bazarr, Radarr, Seerr and Sonarr](docs/images/plugins.png) | ![A Script node's code in the full-size editor: a script that sends a file to 4K or HDR, HD or Already small by its codec, height and size, with suggestions for the video stream's fields open at the cursor and the outputs, parameter and facts listed beside the code](docs/images/script-editor.png) |
| **Plugins**: signed, sandboxed integrations. | **Script node**: your own rule, with suggestions as you type. |

## Install

The image bundles the server, the web UI and [jellyfin-ffmpeg](https://github.com/jellyfin/jellyfin-ffmpeg). Everything (UI, RPC, REST API) is served on port 8080.

The only official image is `ghcr.io/transcoda/transcoda`; the only official npm package is `@transcoda/sdk`; the code lives in the [`transcoda`](https://github.com/transcoda) organization on GitHub. Anything else using the name is not ours ([`SECURITY.md`](SECURITY.md#official-sources)).

```yaml
# docker-compose.yml (full example in docker/docker-compose.yml)
services:
  transcoda:
    image: ghcr.io/transcoda/transcoda:latest
    ports:
      - "8080:8080"
    environment:
      PUID: "1000"
      PGID: "1000"
      PLUGIN_UID: "65001"
      PLUGIN_GID: "65001"
    volumes:
      - ./config:/config
      - /mnt/ssd/transcode:/transcode
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, FSETID, SETUID, SETGID, SETPCAP, KILL]
    read_only: true
    tmpfs:
      - /tmp:size=64m
      - /run/transcoda:size=256m,mode=0755
    pids_limit: 1024
    mem_limit: 4g   # see docker/docker-compose.yml for how to size it
    restart: unless-stopped
```

Then open `http://<host>:8080` and create the admin account. Add a library for a media folder, pick an example workflow, try it on one file, and activate it when the plan looks right.

To let other people in, invite them under **Settings → Users**: you pick a user name and a role (Admin, Editor, Operator or Viewer), and Transcoda makes a one-time link where they choose their own password. Locked out of the only admin account? `docker compose exec -u 1000:1000 transcoda node /app/server/main.js --reset-admin <username>` prints a password-reset link (use your `PUID:PGID`; add `--revoke-tokens` to also revoke that account's API tokens). Details: [Users, roles and API tokens](docs/users.md).

Image tags: `latest` (newest release), `0.1` (newest 0.1.x), `0.1.0` (exact), `main` (unreleased builds). See [`docs/releasing.md`](docs/releasing.md).

Every image built by our GitHub Actions carries a signed build provenance and a package list (SBOM). To check that a release image really came from this repository's Docker workflow, built from that release's tag, with the [GitHub CLI](https://cli.github.com/) (here for 0.8.0):

```sh
gh attestation verify oci://ghcr.io/transcoda/transcoda:0.8.0 --repo transcoda/transcoda \
  --signer-workflow transcoda/transcoda/.github/workflows/docker.yml --source-ref refs/tags/v0.8.0
```

Each release's notes name the image's digest (`ghcr.io/transcoda/transcoda@sha256:…`). For the most control, pin that digest in your compose file instead of a tag: a tag can move to a newer build, a digest can't. More in [`SECURITY.md`](SECURITY.md#verifying-the-image).

<details>
<summary>What the compose file sets up, and why</summary>


- `/config` holds the database, its backups and the generated secret key. `/transcode` is the scratch space for transcodes; put it on a fast disk.
- The container starts as root only to create directories and drop privileges: the server runs as `PUID:PGID` with the capabilities `SETUID`, `SETGID` and `KILL`, and every plugin process runs as `PLUGIN_UID:PLUGIN_GID` (default 65001) with none. `/config` and `/transcode` are made unreadable for other users. With `--user` the plugin user is not available; the image then refuses to start unless you opt out of isolation (see `docs/env.md`).
- Don't let everyone write to your media folders. Plugins run as their own users, not as `PUID:PGID`, so a library folder that anyone can write to (mode `777`, or any folder with write access for others) can be written by a plugin too. On the host, give the library to `PUID:PGID` and take write access away from others, for example `chown -R 1000:1000 /path/to/media` and `chmod -R o-w /path/to/media` (folders then end up `775` or `755`). Transcoda itself only needs `PUID:PGID` to be able to write there.
- The container also gives the server the groups of any `/dev/dri/*` or `/dev/mpp_service` devices you pass in. Existing files in `/config` are not re-owned unless `TRANSCODA_CHOWN_CONFIG=1`.
- With `--user uid:gid` (or `user:` in compose) the user switch is skipped; the mounted `/config` and `/transcode` must then be writable by that user.
- Keep the `cap_drop`/`cap_add`, `no-new-privileges`, `read_only` and `tmpfs` lines from the example: they are what the security notes in `docs/plugin-sdk.md` assume. Never run the container privileged, with `seccomp=unconfined`, or with the Docker socket mounted — a plugin that reaches `docker.sock` is root on the host.
- Hardware transcoding: for NVIDIA see the commented block in `docker/docker-compose.yml`. Include `graphics` in `NVIDIA_DRIVER_CAPABILITIES` (`compute,video,utility,graphics`) so Encode video's shader upscale methods can use the GPU's Vulkan driver; without it they show as unavailable and everything else works. For an Intel GPU (Quick Sync), pass its render node, for example `devices: ["/dev/dri/renderD128:/dev/dri/renderD128"]` (or all of `/dev/dri`); Transcoda finds Intel GPUs by their render node, so `/dev/dri/by-path` is not needed. NVIDIA and Intel GPUs can be used together: set their order in Settings → Queue. An Intel GPU with two video engines (Intel Arc, for example) runs two encodes at once. An AMD GPU is passed in the same way; it encodes only with a VA-API encoder named in Encode video (`hevc_vaapi`, `h264_vaapi`, `av1_vaapi`), see [docs/encode-video.md](docs/encode-video.md#amd-gpus-va-api).
- In a Proxmox LXC container, pass the render node into the container first, with the host's `render` group id: `dev0: /dev/dri/renderD128,gid=993` in `/etc/pve/lxc/<id>.conf` (use the next free `devN`; `getent group render` on the host prints the gid), then restart the container.

Build the image yourself from the repo root: `docker build -f docker/Dockerfile -t transcoda:dev .`

</details>

### Environment variables

The most common ones are `PUID`, `PGID` and `UMASK` (container user; the server also uses `PUID`/`PGID` for the files it replaces), `TZ` (local time zone for run hours and the Jobs page's days; UTC when unset), `TRANSCODA_ALLOWED_HOSTS` and `TRANSCODA_TRUSTED_PROXIES` (reverse proxy), `TRANSCODA_SECRET_KEY`, `TRANSCODA_FFPROBE_PATH` and `TRANSCODA_OUTPUT_ROOTS`. The full list with defaults is in [`docs/env.md`](docs/env.md). Server name, theme, recycle limits, the plugin call timeout and how long the audit log is kept are changed in the UI under Settings; environment variables are shown there read-only.

## Documentation

- [Environment variables](docs/env.md) and reverse proxies
- [Encode video: scale down or up, deinterlace, crop and aim at a VMAF score](docs/encode-video.md)
- [Convert Dolby Vision profile 7 to 8.1](docs/dolby-vision.md)
- [Likely savings: what a workflow would save on a library](docs/likely-savings.md)
- [Plugins: install and set up](docs/plugins.md) · [write your own](docs/plugin-sdk.md) · [settings forms](docs/settings-forms.md)
- [MCP server for AI assistants](docs/mcp.md)
- [Users, roles and API tokens](docs/users.md)
- [Audit log: who changed what](docs/audit-log.md)
- [Remote workers](docs/workers.md)
- [Metrics for Prometheus, Grafana and Home Assistant](docs/metrics.md)
- [Releases and versioning](docs/releasing.md) · [Changelog](CHANGELOG.md)
- [How Transcoda compares with Tdarr, Unmanic and FileFlows](docs/comparison.md)
- [Developer docs](docs/dev/README.md)

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); security problems go through [SECURITY.md](SECURITY.md).

## Development

Setup, the dev servers, the commands and the licence check are in [CONTRIBUTING.md › Setting up](CONTRIBUTING.md#setting-up). How the code is organised: [`AGENTS.md`](AGENTS.md) and [`docs/dev/`](docs/dev/).

## License

Transcoda is free software under the [GNU General Public License v3.0](LICENSE).
