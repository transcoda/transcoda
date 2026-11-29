# Threat model: the plugin sandbox

> **Draft for review.** First pass of the end-to-end review asked for in #248. Findings are from reading the code at the commit this page landed with, plus local throwaway tests of Node's permission model (Node 26.13.1, the host's flags). Nothing was tested against a running server. The binding rules are in [plugins-host.md](plugins-host.md); where this page and the code disagree, the code wins.

## Scope

Third-party plugin code, from install to every call core makes into it: the installer and catalogs, signatures and the blocklist, the host process and its sandbox, the message channel, the fetch proxy, settings secrets, the data the engine hands to plugins and takes back, plugin HTTP triggers, and the Docker image the hosts run in. Not in scope: the server's own authentication, the web UI in general, ffmpeg itself.

The promise the sandbox makes is **accident protection, not a wall**: plugins are trusted code ([plugin-sdk.md](../plugin-sdk.md#what-the-sandbox-does-and-does-not-do), `SECURITY.md`). This model still asks what a plugin written to do harm could do, because that decides which limits must be documented and which are bugs: anything that breaks a sentence of the promise is a bug.

## Assets

| Asset | Where | Why it matters |
| --- | --- | --- |
| Media library | user mounts (`/data`, …) | the user's files; core is the only writer |
| Database | `/config/*.db` | jobs, workflows, users, sessions, tokens, plugin settings |
| Instance secret | `/config/secret.key` | derives the key that seals plugin secrets |
| Plugin secrets | sealed in the database; plaintext only in the server and that plugin's host | API keys for Sonarr, Jellyfin and the like |
| Other plugins | their hosts and staged bundles | one plugin must not disturb another |
| Server availability | the server process, its event loop, memory | a stuck server stops every job |
| Network position | the container's LAN and the internet | a plugin must not reach hosts the user did not approve |
| Signing key | `plugin-signing` environment of transcoda-plugins | signs bundles, the catalog index and the blocklist |
| Trust in what is shown | install dialog, plugin cards | users decide on the hosts and permissions shown |

## Actors

| Actor | Can | Trusted for |
| --- | --- | --- |
| Admin (signed-in session) | install, update, remove, enable plugins; edit settings; add catalogs and keys | everything about plugins |
| API token holder (`jobs:create`) | call plugin triggers | queueing files inside libraries |
| Anonymous network client | reach the HTTP port | nothing |
| Official plugin author | publish through the signed catalog (owner review, CI) | intent, not freedom from bugs |
| Third-party catalog author | publish through a catalog the admin added | whatever the admin accepted |
| Compromised or malicious plugin | run any JavaScript inside its host | nothing beyond the promise |
| Network attacker between server and GitHub | delay or drop catalog and blocklist downloads | nothing (TLS plus signatures) |
| Remote services a plugin talks to | answer `ctx.fetch` requests | their own answers only |

## Trust boundaries

| # | Boundary | Crosses it |
| --- | --- | --- |
| B1 | Internet ↔ installer | catalog index, manifest, bundle, `.sig` files, blocklist |
| B2 | Stored bundle ↔ started host | the verified bytes, staged to the run dir |
| B3 | Server ↔ host process (OS) | uid/gid, capabilities, environment, file descriptors, signals |
| B4 | Plugin code ↔ Node runtime inside the host | permission model: fs, child processes, workers, addons, WASI, inspector, network |
| B5 | Host ↔ server message channel (fd 3) | newline-delimited JSON both ways |
| B6 | Host ↔ fetch proxy ↔ network | requests, secret tokens, responses |
| B7 | Plugin results ↔ engine | build models, conditions, data, finish results, trigger file lists |
| B8 | HTTP client ↔ trigger route ↔ plugin | `POST /api/triggers/:plugin/:trigger` |
| B9 | Container ↔ host machine | mounts, capabilities, memory and pid limits |

## Entry points

- **Install and update** (admin UI): `plugins/service/install.ts`, `update.ts`, `plugins/installer.ts`, `plugins/trust/*`.
- **Start** (every boot, enable, restart): `plugins/runtime/supervisor.ts`, `process.ts`, `isolation.ts`, `plugin-host/main.ts`.
- **Server → host messages**: `init`, `settings`, `validate`, `call` (decide, build, finish, data, run), `migrate`, `test`, `trigger`, `hook`, `cancel`, `fetch-result` (`packages/shared/src/plugins/protocol.ts`).
- **Host → server messages**: `ready`, `result`, `fetch`, `log`, `fatal`; plus stdout and stderr.
- **Trigger route**: `apps/server/src/http/trigger.ts`.
- **Catalog, blocklist refresh**: hourly and on demand (`trust/catalog.ts`, `trust/blocklist.ts`).
- **Release pipeline** (the transcoda-plugins repository, not this one): its release and catalog workflows and its signing and catalog-verification scripts.

## Threats and mitigations by boundary

Plain STRIDE letters: **S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, **E**levation of privilege.

### B1 Internet ↔ installer

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| A forged or altered bundle, index or blocklist | T, S | ed25519 over the exact bytes, detached `.sig`, pinned keys; a missing signature is an error, never "unsigned" | `trust/signature.ts`, `trust/signed-fetch.ts`, `platform/official-plugins.ts` |
| Rollback to an older signed index or blocklist | T | `generated` must not move backwards; verified cache only | `trust/catalog.ts`, `trust/blocklist.ts` |
| Oversized downloads | D | 4 MB index, 1 MB manifest, 32 MB bundle, 16 KB signature | `trust/catalog.ts`, `installer.ts`, `signed-fetch.ts` |
| Path traversal through names or versions | T | ids validated; temp file then rename; refuse symlinks | `installer.ts` |
| Catalog token sent to the wrong host | I | https only, `CATALOG_TOKEN_HOSTS`, rechecked on every redirect | `network/token-hosts.ts` |
| Manifest promising other hosts than the catalog | T | manifest `network` must equal the catalog entry's | `installer.ts` (`parseManifest`) |
| Blocklist suppressed by blocking its download | D | last good list is kept and in force before plugins boot; fails open by design | `trust/blocklist.ts` |
| A custom catalog key silences the official blocklist | T | server warns | `official-keys.ts` |

### B2 Stored bundle ↔ started host

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Bundle changed on disk after install | T | checksum and signature re-verified before every start | `service/service.ts` (`verify`) |
| Blocklisted bundle keeps running | E | blocklist checked at install, update, every start and hourly; running plugins are stopped | `service/service.ts` (`recheckBlocklist`) |
| Bundle claims to be another plugin or version | S | `ready.manifest` compared with the stored manifest (`MANIFEST_KEYS`, `network`) | `runtime/process.ts` (`onReady`) |
| Plugin user reads the stored copies | I | hosts run a staged copy in the run dir (2710, server-owned); `/config` is `o-rwx` | `docker/entrypoint.sh`, `service/service.ts` |

### B3 Server ↔ host process (OS)

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Host signals or inspects the server | E | separate `PLUGIN_UID:PLUGIN_GID`, no capabilities, no-new-privs, cleared groups; identity read from `/proc/<pid>/status` after `ready`, fail closed | `packages/shared/src/plugins/host-flags.ts` (`hostSpawn`), `runtime/isolation.ts`, `runtime/supervisor.ts` |
| Isolation silently off | E | configured but unusable isolation is a start error; production on Linux refuses to run without it unless `TRANSCODA_PLUGIN_ISOLATION=off` | `platform/config.ts`, `runtime/isolation.ts` |
| Environment leaks (tokens, paths) | I | only `PATH` and `NODE_ENV`; a test sets stray server variables. Under Rosetta (Apple silicon, local only) the emulator adds `UV_USE_IO_URING`; it is not a leak from the host (#368, PR #371) | `runtime/process.ts`, `sandbox-expectations.ts` |
| Inherited file descriptors | I | spawn closes everything but stdio and fd 3; probe `fd4` | `fixtures/denial.plugin.ts` |
| ffmpeg inheriting the server's capabilities | E | children wrapped in `setpriv` dropping inheritable and ambient caps | `platform/child-caps.ts` |
| One plugin signals another | D | **not covered**: all hosts share one uid (documented); #379 | — |

### B4 Plugin code ↔ Node runtime

19 denial probes run in a real host (`sandbox-expectations.test.ts`) and in the image CI (`--check-plugin --expect-denials`).

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Reading or writing files | I, T | `--permission` with read grants for the host file and the bundle only, dropped after import | `host-flags.ts`, `plugin-host/main.ts` (`dropGrants`) |
| Grant drop undone by the bundle | I | **gap**: the bundle can replace `process.permission.drop` before it is called; impact limited to reading its own bundle and the host file; #377 | `plugin-host/main.ts` |
| Child processes, workers, addons, WASI, inspector | E | permission model; probed | `sandbox-expectations.ts` |
| `process.binding` | E | `ERR_ACCESS_DENIED` under `--permission`; probed | same |
| `eval`, `new Function` | — | `--disallow-code-generation-from-strings`; not a boundary: `vm` and `data:` imports still run strings (documented) | `host-flags.ts` |
| Raw network (TCP, UDP, DNS, TLS, WebSocket) | I, E | **denied on Node 26** under `--permission` without `--allow-net` (checked locally), but no probe pins it and the docs still call it uncovered; #376 | `host-flags.ts` |
| Global `fetch` | I | replaced before the bundle loads; probed at top level too | `plugin-host/main.ts` (`hardenGlobals`) |
| Host facts (`os.hostname`, `os.networkInterfaces`, `process.report`) | I | readable; only leaves through `ctx.fetch` to allowed origins. Accepted | — |
| A permission-model bypass (a Node bug) | E | second layer is the OS user: no capabilities, `/config` and `/transcode` closed to it. Media mounts are protected only by their own Unix modes | `docker/entrypoint.sh` |

### B5 Message channel

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Malformed frames crash the server | D | the server frames fd 3 itself; a bad or oversized frame stops that plugin for good | `runtime/channel.ts` |
| Forged answers | S, T | each message is zod-checked (`parseHostMessage`); results matched to pending ids; unknown ids dropped | `runtime/process.ts` |
| Borrowing another call's fetch context via `callId` | E | contexts are per process: a plugin can only reach its own calls' candidate settings | `runtime/process.ts` (`routeFetch`) |
| Secrets in results, logs, errors | I | the server redacts with its own list of current and rotated secrets, independent of the host's redaction | `runtime/supervisor.ts`, `plugin-host/redact.ts` |
| Flooding with large frames or logs | D | 16 MB frame cap, 100 lines/s for output and logs; frames are still parsed on the main thread first; #378 | `channel.ts`, `supervisor.ts` |
| Hung calls, ignored cancels | D | per-hook timeouts, `cancelGraceMs` then kill, restart backoff, crash-loop guard | `runtime/process.ts`, `supervisor.ts`, migration 0012 |
| Memory | D | `--max-old-space-size`, RSS poll every second, container limit; OOM priority not set; #378 | `runtime/process.ts` |
| CPU | D | only call timeouts; nothing bounds code outside calls; #378 | — |

### B6 Fetch proxy

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Requests to hosts the user did not approve | I | exact-origin allowlist, no wildcards; checked before and after secret substitution | `network/fetch-proxy.ts` (`checkOrigin`) |
| Allowlist differs from the hosts shown at install | S, I | **gap**: the proxy uses `ready.integration.allowedOrigins`, the start check compares `ready.manifest.network`; nothing ties the two; #375 | `plugins/settings.ts` (`policyOf`), `service/install.ts`, `runtime/process.ts` |
| SSRF to loopback, metadata, link-local | E | address pinning: resolve once, classify every answer, connect to the checked address; redirects and 429 retries re-pinned | `network/fetch-proxy.ts` (`pin`), `network/address-policy.ts` |
| SSRF into the LAN | E | private ranges only for an origin that is itself private | `address-policy.ts` (`isPrivateHost`) |
| A few special-purpose ranges count as public | E | low; #381 | `address-policy.ts` |
| Redirect to another origin | I | same-origin only, at most 5 | `fetch-proxy.ts` |
| A secret sent to the wrong place | I | tokens substituted only for the plugin's own fields, only after the origin check; ambiguous field names refused | `fetch-proxy.ts` (`substituteInput`) |
| Header smuggling | T | hop-by-hop and `host` headers dropped; Node refuses CR/LF in headers | `fetch-proxy.ts` |
| Plugin reads its own secrets | I | by design: the host gets plaintext settings. The token scheme guards against accidental logging, not a malicious plugin | `plugin-host/main.ts` |
| A service echoes the secret back | I | accepted, documented | `fetch-proxy.ts` |
| Request floods | D | concurrency, rate, queue cap (100), body cap, deadline | `fetch-proxy.ts` |

### B7 Plugin results ↔ engine

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| A build hook makes ffmpeg read another file or write subtitles elsewhere | T, I | the walk refuses changed extra inputs, re-pointed streams, sidecar outputs and loudness | `engine/walk/model-diff.ts` (`pluginGuard`) |
| Other parts of a build hook's result | T | **gap, details held back until fixed**; #374 | `engine/walk/model-diff.ts`, `engine/model/render.ts` |
| Plugin finish steps undoing the write | T | finish phases limited to library-manager, media-server, notify; run after the write, never undo it | `nodes/remote.ts`, `packages/shared/src/plugins/types.ts` |
| Oversized or malformed answers | D | zod checks, 2000-character messages, migration results ≤ 256 kB | `plugin-host/main.ts`, `nodes/remote.ts` |
| Plugin-supplied text in the UI | T | rendered as text by React; only `http(s)` links become links (`webLink`) | `apps/web/src/plugins/PluginsPage/plugin-text.ts` |
| Plugin settings schemas with costly regexes | D | the server drops `pattern`, `format`, `patternProperties`; strings capped | `nodes/plugin-settings-schema.ts` |

### B8 Trigger route

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Anonymous callers learn which plugins exist | I | token checked before the 404 | `http/trigger.ts` |
| Queueing arbitrary paths | T | `checkPath` keeps files inside a library; relative paths refused; at most 100 files | `http/trigger.ts`, `service/triggers.ts` |
| Credentials leaking to the plugin | I | credential headers stripped | `service/triggers.ts` (`triggerHeaders`) |
| Large bodies, slow plugins | D | 2 MB body, 5 s timeout, 503 when not running | `http/trigger.ts` |
| Who triggered what | R | the job is created by the token's user; one log line per call with counts only | `http/trigger.ts` |

### B9 Container ↔ host machine

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Container escape | E | compose: `cap_drop: ALL` plus a short list, `no-new-privileges`, read-only rootfs, tmpfs for `/tmp` and the run dir, pid and memory limits; "never privileged or docker.sock" | `docker/docker-compose.yml` |
| Server holds `CAP_SETUID`, `CAP_SETGID`, `CAP_KILL` | E | needed to start hosts; bounding set limited to those three. A compromised server could switch to uid 0 inside the container, without other capabilities. Accepted for now | `docker/entrypoint.sh` |
| Plugin user shares a device group | E | `PLUGIN_GID` must not be a device group; groups cleared | `docker/entrypoint.sh` |
| Image provenance | T | signed provenance and SBOM, digest pinning (`SECURITY.md`) | `.github/workflows/docker.yml` |

### The release pipeline (transcoda-plugins)

Reviewed from the plugins repository's maintaining guide and its workflows (paths there, not here). The signing key lives only in the `plugin-signing` environment (required reviewers, `main` and `*-v*` only); the jobs that see it install nothing, restore no cache and run only scripts that import `node:` modules alone; builds run without any cache; tags must be on `main`; every action is pinned by SHA; `pr-gate` requires the owner's label for risky paths and the owner's approval for outside PRs. Bundles are checked statically (a scan for forbidden modules and globals) and in core's real host (`--check-plugin`) before signing. Each release has a build provenance attestation.

Residuals: one key signs bundles, the index and the blocklist (no domain separation; the index pins each bundle's sha256, so a cross-type swap is not useful today); the blocklist has no second offline key (#292); core shows the attestation as a link but does not verify it.

## Residual risks (accepted or documented)

1. Plugins are trusted code: a plugin can use its own secrets as it likes and send any data core gives it to its allowed origins.
2. All isolated hosts share one uid and can signal each other (#379 asks whether to change that).
3. `vm` and `data:` imports run strings; `--disallow-code-generation-from-strings` is not a boundary.
4. The Node permission model is the only wall between plugin code and the files the plugin user can reach; a Node bug there leaves the OS user as the second layer. Media mounts are protected only by their own modes, so a world-writable library is exposed to such a bug.
5. The blocklist fails open when it cannot be fetched (#380 makes that visible).
6. Isolation off (`TRANSCODA_PLUGIN_ISOLATION=off`, macOS, dev plugins) means hosts run as the server's user.
7. A plugin with a private allowed origin can reach other hosts on that private network if the name resolves there; the allowlist is per origin, not per address.
8. Host facts (hostname, network interfaces) are readable inside the host.
9. Under Rosetta (local Apple silicon runs only) the emulator adds `UV_USE_IO_URING=0` to every `node` exec and keeps low file descriptors open on its own binaries. Not a production path; #368 / PR #371 make the expectation table accept those two answers only when Rosetta is detected.

## Gaps, by priority

| Priority | Gap | Issue | Milestone |
| --- | --- | --- | --- |
| 1 | Build hook result check needs tightening (details held back until fixed) | #374 | 0.10.0 |
| 2 | Fetch allowlist is not tied to the hosts checked at install | #375 | 0.11.0 |
| 3 | Network denial is real on Node 26 but not pinned by a probe; docs understate it | #376 | 0.11.0 |
| 4 | Resource limits: CPU, OOM priority, channel flooding, fetch memory | #378 | 0.11.0 |
| 5 | The bundle can neuter the host's permission drop | #377 | 0.11.0 |
| 6 | Hosts share one uid | #379 | 0.11.0 |
| 7 | Stale blocklist is invisible | #380 | 0.11.0 |
| 8 | A few special-purpose address ranges count as public | #381 | 0.11.0 |

Open questions for the owner: whether the promise should name the network denial as a guarantee once #376 pins it; whether media mounts deserve a line in the user docs (not world-writable); whether to verify plugin attestations in core or keep them as information.
