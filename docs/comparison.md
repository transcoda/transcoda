# How Transcoda compares

The table in the [README](../README.md#how-it-compares) compares Transcoda with the three direct alternatives: [Tdarr](https://tdarr.io), [Unmanic](https://github.com/Unmanic/unmanic) and [FileFlows](https://fileflows.com). This page lists where each answer about them comes from, so it can be checked and kept current.

**Last checked:** 28 Nov 2026, against Tdarr 3.10.00 (released 25 Nov 2026), Unmanic 0.4.1 (14 Aug 2026) and FileFlows 26.11 (Nov 2026). The table is checked again at each minor release of Transcoda. If something is wrong or out of date, [open an issue](https://github.com/transcoda/transcoda/issues/new/choose) with a link to the source.

"Not documented" means we found nothing in the official docs either way. It does not mean the feature is missing.

## Sources per row

| Row | Tdarr | Unmanic | FileFlows |
| --- | --- | --- | --- |
| Visual workflow editor | Flows, beside the classic plugin stack: [download page][td-dl], [plugins][td-plugins] | A plugin list per stage, not a graph: [workflow docs][um-workflow] | [Flow editor][ff-editor] |
| Dry run on one file | The "Require Review" step holds the output in staging: [Require Review][td-review] | No one-file dry run documented; the `pending/test` endpoint only tests the file-test stage: [repo][um-repo] | No dry run documented; the docs suggest a test library: [getting started][ff-start] |
| Result checked before replacing | Duration-ratio and health-check steps you add to a flow: [plugins][td-plugins] | A VMAF audit plugin records quality but doesn't block: [plugins][um-plugins] | "Video Has Errors" and "File Size Compare" elements you add: [Video Has Errors][ff-errors], [plugins][ff-plugins] |
| Recycle folder and restore | No; a flow can copy the original elsewhere: [plugins][td-plugins] | The Mover2 plugin can keep the source: [plugins][um-plugins] | "Keep Original" on completion, no recycle folder: [libraries][ff-libraries] |
| Approve before replacing | Require Review: [Require Review][td-review] | None documented: [workflow docs][um-workflow] | A flow can move files to a review folder and notify: [plugins][ff-plugins] |
| Tracks by language, defaults | Remove Stream By Property, Set Default Audio: [plugins][td-plugins] | Remove by language, reorder; no default flag: [plugins][um-plugins] | Language Remover, Set Default Track: [FFmpeg Builder][ff-builder] |
| Damaged source files | Health check is a core worker type: [download page][td-dl], [repo][td-repo] | No official plugin found: [plugins][um-plugins] | "Video Has Errors" element: [Video Has Errors][ff-errors] |
| GPU encoding | NVENC, QSV, VA-API, AMF, VideoToolbox (and rkmpp): [plugins][td-plugins] | NVENC, QSV, VA-API in the official transcoder plugin: [plugins][um-plugins] | NVENC, QSV, VA-API, AMF, VideoToolbox, Vulkan: [encode options][ff-encode] |
| Several machines | Nodes; 5 free, 100 with Pro: [download page][td-dl] | Linked installs; 3 free, unlimited for supporters: [docs][um-docs] | Processing nodes; 1 free, 10 with Personal: [pricing][ff-pricing] |
| Media servers | Plex refresh plugin; others through a web request step: [plugins][td-plugins] | Jellyfin and Plex plugins: [plugins][um-plugins] | Jellyfin, Plex and Emby: [plugins][ff-plugins] |
| Notifications | Apprise and web request; built-in Discord is Pro: [download page][td-dl], [plugins][td-plugins] | Discord webhook and Pushbullet plugins: [plugins][um-plugins] | Apprise, Discord, Email, Gotify, Pushover, Pushbullet, Telegram: [plugins][ff-plugins] |
| Plugins signed and sandboxed | JavaScript plugins; signing or sandboxing not documented: [plugins][td-plugins] | Python plugins from repositories; signing or sandboxing not documented: [repo][um-repo] | Plugins and scripts; signing or sandboxing not documented: [plugins][ff-plugins] |
| Prometheus metrics | No; space-saved stats, dashboards with Pro: [download page][td-dl] | No; file-size stats and Unmanic Central: [docs][um-docs] | Not documented; Reporting is paid: [pricing][ff-pricing] |
| REST API, MCP | REST API with keys: [API][td-api]; MCP only from the community ([example][td-mcp]) | REST API: [repo][um-repo]; no MCP found | REST API: [API][ff-api]; no MCP found |
| Login | Users, roles, free OIDC sign-in, on by default since 3.00: [download page][td-dl] | None; the docs suggest basic auth on a reverse proxy: [basic auth guide][um-auth] | User security and SSO need the Personal tier: [pricing][ff-pricing] |
| Runs on | Docker; Windows, macOS, Linux: [repo][td-repo] | Docker, pip, Windows, macOS: [repo][um-repo], [Windows][um-windows] | Docker; Windows, macOS, Linux: [versions][ff-versions] |
| Licence, price | Closed source (EULA); Pro $4.99/month or $49.99/year: [repo][td-repo], [download page][td-dl] | GPL-3.0; supporter tier: [repo][um-repo], [docs][um-docs] | Closed source; Personal $6.99/month, $59.99/year or $249.99 once: [pricing][ff-pricing] |

Transcoda's own media server cell: the Jellyfin plugin is released; the Plex and Emby plugins are merged in [transcoda-plugins](https://github.com/transcoda/transcoda-plugins/pull/83) but not released yet, so they are in the catalog from the next plugins release.

Transcoda's own notifications cell: the Discord, ntfy and Slack plugins and the built-in webhook are released; the Apprise plugin is merged in [transcoda-plugins](https://github.com/transcoda/transcoda-plugins/pull/82) but not released yet, so it is in the catalog from the next plugins release.

The shared basics (watching folders, run hours, keeping the original when the result isn't smaller enough, Sonarr and Radarr) come from the same pages: [Tdarr plugins][td-plugins], [Unmanic docs][um-docs] and [plugins][um-plugins], [FileFlows libraries][ff-libraries] and [plugins][ff-plugins].

[td-dl]: https://tdarr.io/download
[td-repo]: https://github.com/HaveAGitGat/Tdarr
[td-plugins]: https://github.com/HaveAGitGat/Tdarr_Plugins
[td-review]: https://docs.tdarr.io/docs/plugins/flow-plugins/index/tools/Require%20Review
[td-api]: https://docs.tdarr.io/docs/api
[td-mcp]: https://github.com/maximeallanic/tdarr-mcp
[um-docs]: https://docs.unmanic.app/
[um-repo]: https://github.com/Unmanic/unmanic
[um-plugins]: https://github.com/Unmanic/unmanic-plugins
[um-workflow]: https://docs.unmanic.app/docs/using_unmanic/workflow
[um-windows]: https://docs.unmanic.app/docs/installation/windows
[um-auth]: https://docs.unmanic.app/docs/guides/basic_auth_nginx
[ff-pricing]: https://fileflows.com/pricing
[ff-editor]: https://fileflows.com/docs/webconsole/flows/editor
[ff-plugins]: https://fileflows.com/docs/plugins
[ff-builder]: https://fileflows.com/docs/plugins/video-nodes/ffmpeg-builder
[ff-errors]: https://fileflows.com/docs/plugins/video-nodes/logical-nodes/video-has-errors
[ff-libraries]: https://fileflows.com/docs/webconsole/libraries
[ff-encode]: https://fileflows.com/docs/plugins/video-nodes/ffmpeg-builder/video-encode-advanced
[ff-versions]: https://fileflows.com/docs/versions
[ff-start]: https://fileflows.com/docs/getting-started
[ff-api]: https://fileflows.com/docs/webconsole/api

## What Transcoda doesn't plan to match

- **Native Windows and macOS apps.** Transcoda runs as one Docker container on purpose.
- **Apple VideoToolbox.** It isn't available inside a Linux container.
- **Images, audio and books.** FileFlows processes any file type; Transcoda is for video libraries.
