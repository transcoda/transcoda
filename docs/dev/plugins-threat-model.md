# Threat model: the plugin sandbox

The end-to-end review of the plugin sandbox (#248): what a plugin, a catalog or a network position could reach, what stops it today, and what is left. It describes `main` after the 0.11.0 hardening (#375 to #381) and the server side of Auto-discover (#420, #426). The binding rules are in [plugins-host.md](plugins-host.md), the promise users read in [plugin-sdk.md](../plugin-sdk.md#what-the-sandbox-does-and-does-not-do). Where this page and the code disagree, the code wins and this page needs updating.

Method: reading the code, the tests that pin each rule (the denial probes, the image CI's `sandbox` and `hardening` jobs) and the merged pull requests. Nothing was tested against a running server. File references are relative to `apps/server/src/` unless they start with `packages/`, `apps/web/`, `docker/` or `.github/`.

Report a weakness privately ([SECURITY.md](../../SECURITY.md)), never in a public issue. Public issues opened from this review describe the protection that is needed, not how to get around the current one.

## Scope and the promise

In scope: third-party plugin code from install to every call core makes into it, the catalogs, signatures and blocklist, the host process and its sandbox, the message channel, the fetch proxy, settings secrets, what plugins hand back to the engine, the UI and API that show plugin data, plugin triggers, Auto-discover, the Docker image the hosts run in, and the plugins repository's signing pipeline as far as core relies on it. Not in scope: the server's own authentication, the web UI in general, ffmpeg itself.

The promise is **accident protection, not a wall**: plugins are trusted code. This model still asks what a plugin written to do harm could do, because that decides which limits must be documented and which are bugs. Anything that breaks a sentence of the promise is a bug.

## Assets

| Asset | Where | Why it matters |
| --- | --- | --- |
| Media library | user mounts (`/data`, …) | the user's files; core is the only writer |
| Database | `/config/*.db` | jobs, workflows, users, sessions, tokens, sealed plugin settings |
| Instance secret | `/config/secret.key` | derives the key that seals plugin secrets |
| Plugin secrets | sealed in the database; plaintext only in the server and that plugin's own host | API keys for Sonarr, Jellyfin and the like, which can act on those services |
| Other plugins | their hosts, staged bundles, secrets | one plugin must not disturb or read another |
| Server availability | the server process, its event loop and memory | a stuck server stops every job |
| Network position | the container's LAN and the internet | a plugin reaches only the hosts the user approved |
| Signing key | the `plugin-signing` environment of transcoda-plugins | signs bundles, the catalog index and the blocklist |
| Trust in what is shown | install dialog, plugin cards, MCP answers | admins and their tools decide on what is shown |

## Actors

| Actor | Can | Trusted for |
| --- | --- | --- |
| Admin (signed-in session) | install, update, remove, enable plugins; edit settings; add catalogs and keys; run Auto-discover; turn plugin developer mode on | everything about plugins |
| Plugin developer (with the admin's folder and switch) | put unsigned bundles in `TRANSCODA_PLUGIN_DEV_DIR` while developer mode is on | the same as any plugin: nothing beyond the promise |
| API token holder (`jobs:create`) | call plugin triggers | queueing files inside libraries |
| MCP client (token) | read plugin state, jobs and logs; save workflows; approve with `jobs:approve` | what its token's scopes allow |
| Anonymous network client | reach the HTTP port | nothing |
| Official plugin author | publish through the signed catalog (owner review, CI) | intent, not freedom from bugs |
| Third-party catalog author | publish through a catalog the admin added | whatever the admin accepted |
| Compromised or malicious plugin | run any JavaScript inside its host | nothing beyond the promise |
| Network attacker between server and GitHub | delay, drop or replay catalog and blocklist downloads | nothing (TLS plus signatures) |
| Services a plugin talks to, devices on the LAN | answer `ctx.fetch` requests and Auto-discover probes | their own answers only |

## Trust boundaries

| # | Boundary | What crosses it |
| --- | --- | --- |
| B1 | Internet ↔ catalog, signatures, blocklist | index, manifest, `.sig` files, blocklist |
| B2 | Download ↔ stored plugin (install, update) | manifest, bundle, the hosts and discovery shown in the dialog |
| B3 | Stored bundle ↔ started host (bundle load) | the verified bytes, staged; the `ready` message; in developer mode, unsigned bundles from the development folder |
| B4 | Server ↔ host process (OS) | uid, gid, capabilities, environment, file descriptors |
| B5 | Plugin code ↔ Node runtime (permission model) | fs, child processes, workers, addons, WASI, inspector, sockets |
| B6 | Host ↔ server message channel (fd 3) | newline-delimited JSON both ways, stdout, stderr |
| B7 | Host ↔ fetch proxy ↔ network | requests, secret tokens, responses |
| B8 | Filesystem | the media mounts, `/config`, the run directory |
| B9 | Environment and secrets | settings, sealed secrets, the process environment |
| B10 | Host ↔ host (uid, signals) | signals, `/proc` |
| B11 | Resources | CPU, memory, processes, the server's event loop |
| B12 | Plugin output ↔ engine, UI, API, MCP; trigger route | build models, finish answers, texts, triggers |
| B13 | Auto-discover: core ↔ LAN | probes the server sends on an admin's request |
| B14 | Container ↔ host machine | mounts, capabilities, memory and pid limits |

STRIDE letters: **S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, **E**levation of privilege.

### B1 Catalog, signatures, blocklist

Assets: which code runs; the blocklist's power to stop known-bad builds.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| A forged or altered bundle, index or blocklist | S, T | ed25519 over the exact bytes, detached `.sig`, pinned keys; a missing signature is an error, never "unsigned" | `plugins/trust/signature.ts`, `plugins/trust/signed-fetch.ts`, `platform/official-plugins.ts`, `platform/signing-keys.ts` |
| Rollback to an older signed index or blocklist | T | `generated` must not move backwards; only verified documents are cached | `plugins/trust/catalog.ts`, `plugins/trust/blocklist.ts` |
| Oversized downloads | D | 4 MB index, 1 MB manifest, 32 MB bundle, a small signature cap, a 1 MB attestation answer within 15 s | `plugins/trust/catalog.ts`, `plugins/installer.ts`, `plugins/trust/signed-fetch.ts`, `plugins/trust/attestation.ts` |
| Catalog token sent to the wrong host | I | https only, `CATALOG_TOKEN_HOSTS`, rechecked on every redirect; downloads use `node:http(s)`, not the global `fetch` | `plugins/network/token-hosts.ts`, `plugins/trust/http-get.ts` |
| Blocklist suppressed by blocking its download | D | the last good list is in force before any plugin boots; after 3 days without a refresh the Plugins page warns and a metric shows the age (#380) | `plugins/trust/blocklist.ts`, `metrics/catalog.ts` |
| A custom catalog key silences the official blocklist | T | the server logs a warning at start | `plugins/trust/official-keys.ts` |
| A bundle signed with the CI key but not built by the release workflow | S, T | official installs and updates need a Sigstore build provenance for the bundle's sha256 from the plugins repository's release workflow at the release tag or `main`, verified offline against a bundled trusted root; missing or failed refuses; the result is stored, never rechecked at start (#438) | `plugins/trust/attestation.ts`, `plugins/service/attestation.ts`, `platform/sigstore-trusted-root.json` |
| Unsigned custom catalogs | S | shown with a warning; a key can be pinned per catalog | `plugins/service/catalogs.ts` |

Residual: one key signs bundles, the index and the blocklist, and it lives in CI. Whoever holds it could sign a build and a blocklist alike until a core release drops the key. A first install takes any validly signed index; a network attacker can replay the newest index the server has seen, or block refreshes (fails open, now visible). Since #438 core verifies the build attestation at install and update, so the key alone no longer gets a build accepted from the official catalog: it would also take a release run of the plugins repository's release workflow (which needs a tag on `main`) or a compromise of Sigstore or GitHub's OIDC issuer. Plugins installed before the check are not re-checked; the next update checks them. Custom catalogs have no attestation and rely on their signature alone.

### B2 Install and update

Assets: the hosts and discovery the admin agrees to; the stored copy.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Path traversal through names or versions | T | ids and versions validated; temp file then rename; symlinks refused | `plugins/installer.ts` |
| A manifest promising other hosts or discovery than the catalog | S | `network` and `discovery` must equal the catalog entry's, each when the catalog carries it | `plugins/installer.ts` (`parseManifest`) |
| A bundle that asks the proxy for other hosts than the dialog showed | S, I | the proxy's allowlist is the stored manifest's `network` (#375); a `ready` whose `allowedOrigins` differ entry for entry is `bad-manifest` | `plugins/settings.ts` (`policyOf`), `plugins/runtime/ready-check.ts` (`readyMismatch`) |
| Blocklisted build installed | E | checked at install and update | `plugins/service/install.ts`, `plugins/service/update.ts` |
| Installing without an admin | E | signed-in admin session only (`Plugin management is a UI action`); no token scope or MCP tool | `rpc/procedures/plugins.ts` |

Residual: a catalog entry without a `network` list shows "Not listed"; for manifests from before SDK 1.3.0 the integration's own `allowedOrigins` are used. The admin's settings decide what a `$settings.<field>` origin resolves to, so typing a url widens the allowlist, by design.

### B3 Bundle load

Assets: that what runs is what was verified, under the name it was verified as.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Bundle changed on disk after install | T | checksum and signature verified again before every start | `plugins/service/service.ts` |
| Blocklisted bundle keeps running | E | checked before every start and hourly; a running plugin it names is stopped | `plugins/service/service.ts` (`recheckBlocklist`) |
| Bundle claims to be another plugin or version, or other hosts or discovery | S | `ready.manifest` compared with the stored manifest; discovery is read only from the stored manifest | `plugins/runtime/ready-check.ts`, `plugins/runtime/process.ts` (`onReady`) |
| The bundle's top-level code undoes the permission drop | E | `drop` and `has` are captured before the import; a grant that survives the drop is fatal (#377) | `plugin-host/main.ts` (`permissionModel`, `dropGrants`) |
| Bundle captures the real `fetch` | I | the global is replaced before the import | `plugin-host/main.ts` (`hardenGlobals`) |
| Plugin user reads the stored copies in `/config` | I | hosts run a staged copy in the run directory; `/config` has no access for others | `docker/entrypoint.sh`, `plugins/installer.ts` |
| Unsigned code runs through developer mode without the admin knowing | E | needs both `TRANSCODA_PLUGIN_DEV_DIR` and the `plugins.devMode` setting (default off); the setting changes only in a person's session (`settings.update` refuses every API token; no MCP tool); every page shows a banner while it is on, and each plugin is marked Development | `platform/config.ts`, `rpc/procedures/settings.ts`, `plugins/service/service.ts` (`applyDevMode`), `apps/web/src/shell/Shell.tsx` |
| A development bundle takes the place of an installed, signed plugin (its name, settings, workflows) | S | refused with the reason while a plugin of that name is installed; installing over a loaded development plugin is refused too | `plugins/service/dev-folder.ts` (`holder`), `plugins/service/install.ts` |

Residual: the bundle's top-level code runs before the drop, while it can still read its own bundle and the host file (both public). The identity check after `ready` proves what runs from then on, not the bundle's first lines.

Residual (developer mode): whoever can write to the development folder while the mode is on runs code as a plugin, with no signature, checksum or blocklist between them and the sandbox. The sandbox is the same as for any plugin, so this is the promise's "plugins are trusted code", with the folder's write access as the trust decision; the admin makes it by setting the variable and the switch, and the banner keeps it in view. Mount the folder read-only in the container.

### B3a Declarative plugins

A declarative plugin (#478) is a JSON document the host reads as data and runs with the SDK's runner, in the same host, sandbox and fetch proxy as a bundle (see [plugins-host.md](plugins-host.md#declarative-plugins)). It is distributed, signed and blocklisted as a bundle. Assets: the integration's secrets, the services it reaches, and that the document runs no code.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| A template is used as an expression (code in a "manifest") | E | placeholders only (`{scope.name}`); any other brace is a load error; values are put in once and never scanned again | `packages/sdk/src/declarative-template.ts` (`parseTemplate`, `renderText`) |
| A file name or other media value changes the request (path climb, an added query parameter, header or JSON field) | T | url values percent-encoded as one piece and rendered `.`/`..` segments refused; query values form-encoded; JSON built as a value and serialized; header values with CR, LF or NUL fail the step | `declarative-template.ts` (`renderUrl`, `renderJson`), `declarative.ts` (`send`) |
| The document sends a secret somewhere visible (a url, a message) | I | a secret placeholder is allowed only in auth, header and query values and the body; secrets reach the proxy as tokens | `declarative.ts` (`SECRET_PLACES`), `plugin-host/redact.ts` |
| The document reaches a host the admin did not enter | I | a request url must start with a url setting; those are the only `allowedOrigins`, so the install dialog lists only settings | `declarative.ts` (`checkRequest`, `originsOf`) |
| A secret webhook url (`secretUrl`, #490) leaks its path or query (logs, traces, errors, API, MCP, UI) or is sent to another host | I | stored and masked as a secret; the server refuses a value with user info, another scheme, a fragment or no path or query on save, also while the plugin is stopped; redacted by value, by the part after its origin, its path, its query, every path suffix ending at the last segment (`4417/<token>`), every path segment, every query `name=value` pair and every query value, each as written, normalized and decoded, when at least 4 characters long (a shorter piece such as `api` is not redacted, and a longer generic one such as `webhooks` is, which only over-redacts); a service echoing the token back is covered by the same forms; the host sends `<origin>/<surl token>` for the exact normalized url and redacts any other form; the proxy substitutes it only as the first path segment after its own origin, refuses it anywhere else, refuses user info, schemes other than http(s) and `.`/`..` segments after it, and re-checks the origin after substitution; redirects stay same-origin; the runner allows only a query after it | `packages/sdk/src/integration.ts` (`secretUrl`), `declarative.ts` (`checkRequest`), `declarative-template.ts` (`renderSecretUrl`), `plugin-host/redact.ts` (`secretUrlToken`, `secretUrlForms`), `plugins/network/substitute.ts` (`leadingSecretUrl`) |
| A JavaScript bundle passes as declarative to look harmless ("No plugin code" on the Plugins page and in the install dialog), or the reverse | S | the host decides by content and never imports a document; a file that starts with `{` and is not a valid document is refused. The claim is shown only when the manifest says `declarative` (set by `pluginManifest` for a `declarativePlugin` only), the signed catalog entry agrees (a mismatch is refused, an entry without the key drops the claim), the bytes are a valid document at install, update, every start and in developer mode, and the host's `ready` confirms it read a document (set from how it read the file, never from the plugin). A code bundle claiming it is refused with "the manifest says the plugin is declarative, but its bundle is JavaScript" | `plugins/trust/declarative.ts` (`declarativeClaimProblem`), `installer.ts` (`parseManifest`), `service/service.ts` (`prepareBundle`), `runtime/ready-check.ts`, `plugin-host/main.ts` (`manifestOf`, `loadDeclarative`) |

Residual: a declarative plugin still sends the admin's secrets to the hosts in its settings, and its authors choose what it sends; trust in the source (the signed catalog) matters as for any plugin. A service that echoes a secret back puts it in the answer, which a `message` may then show (redacted by value like any plugin text).

### B4 Host process (OS)

Assets: the server process; the container's privileges.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Host signals or inspects the server | E | its own uid, shared plugin gid, groups cleared, no capabilities, no-new-privs; identity read from `/proc/<pid>/status` after `ready`, fail closed | `packages/shared/src/plugins/host-flags.ts` (`hostSpawn`), `plugins/runtime/isolation.ts`, `plugins/runtime/supervisor.ts` |
| Isolation silently off | E | configured but unusable isolation is a start error; production on Linux refuses to run without it unless `TRANSCODA_PLUGIN_ISOLATION=off` | `platform/config.ts` (`parseIsolation`), `plugins/runtime/isolation.ts` (`assertIsolationUsable`) |
| Inherited file descriptors | I | spawn passes stdio and fd 3 only, no stdin; probed (`fd4`) | `plugins/runtime/process.ts`, `plugins/testing/fixtures/denial.plugin.ts` |
| ffmpeg inheriting the server's capabilities | E | children wrapped in `setpriv`, dropping inheritable and ambient capabilities | `platform/child-caps.ts` |
| Dev plugins or inspect mode in production | E | refused in production | `platform/config.ts` |
| A development bundle (developer mode) runs as the server's user | E | probed and run like any plugin: a staged copy, a uid of the supervisor's range, the identity check after `ready` | `plugins/service/dev-mode.ts` (`probe`, `bundle`), `plugins/runtime/supervisor.ts` (`probe`) |

Residual: with isolation off (`TRANSCODA_PLUGIN_ISOLATION=off`, a container started with `--user`, macOS, dev plugins) every host runs as the server's user, as the promise says. The host's bounding set stays at the server's (dropping it needs `CAP_SETPCAP`); with no permitted capabilities and no-new-privs it cannot be used.

### B5 Permission model

Assets: everything the plugin user could reach through Node.

28 denial probes run in a real host (`plugins/runtime/sandbox-expectations.test.ts` against `sandbox-expectations.ts`) and in the image CI (`--check-plugin --expect-denials`, `.github/workflows/docker.yml`). A Node upgrade that changes an answer fails the suite.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Reading or writing files | I, T | `--permission`, read grants for the host file and the bundle only, dropped after the import | `packages/shared/src/plugins/host-flags.ts`, `plugin-host/main.ts` |
| Child processes, workers, addons, WASI, inspector, `process.binding` | E | denied by the permission model; probed | `plugins/runtime/sandbox-expectations.ts` |
| Raw network: TCP, TLS, UDP, Unix sockets, listening, `node:http`, DNS | I, E | never `--allow-net`; each probed (#376); a test pins that `hostExecArgv` never grants it | `host-flags.ts`, `sandbox-expectations.ts`, `packages/shared/src/index.plugins.test.ts` |
| Strings run as code | — | `--disallow-code-generation-from-strings`; not a boundary (`vm` and `data:` imports still run strings), documented | `host-flags.ts` |
| Host facts (`os.hostname`, interfaces, `process.report`) | I | readable; they leave only through `ctx.fetch` to allowed origins. Accepted | — |

Residual: the permission model is the one wall between plugin code and the network, the filesystem and process creation. A flaw in it leaves the OS user (B4, B8, B10) as the second layer. A network namespace per plugin would need a separate container.

### B6 Message channel

Assets: the server's event loop and its view of each plugin.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Malformed or oversized frames crash the server | D | the server frames fd 3 itself (no Node `ipc`); a bad frame stops that plugin for good (`protocol`) | `plugins/runtime/channel.ts` |
| Forged answers | S, T | every message zod-checked (`parseHostMessage`); results matched to pending ids; unknown ids dropped | `packages/shared/src/plugins/protocol.ts`, `plugins/runtime/process.ts` |
| Borrowing another call's context through `callId` | E | contexts are per process; a plugin reaches only its own calls' candidate settings | `plugins/runtime/process.ts` (`routeFetch`) |
| Secrets in results, logs, errors | I | the server redacts with its own list of current and rotated secrets, independent of the host's | `plugins/runtime/supervisor.ts`, `plugin-host/redact.ts` |
| Flooding with frames or logs | D | 16 MB frame cap; a byte budget per host (two frames at once, then 4 MiB/s; the server pauses reading instead of parsing, #378); 100 lines/s for output; logs cut to 65,536 characters | `plugins/runtime/channel.ts` (`openChannel`), `plugins/runtime/supervisor.ts`, `protocol.ts` (`capLogText`) |
| Hung calls, ignored cancels | D | per-hook timeouts, `cancelGraceMs` then kill, restart backoff, crash-loop guard | `plugins/runtime/process.ts`, `plugins/runtime/supervisor.ts`, migration 0012 |

Residual: a frame up to the cap is still parsed on the main thread; the budget bounds how often.

### B7 Fetch proxy

Assets: the network position; the plugin's own secrets.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Requests to hosts the user did not approve | I | exact-origin allowlist from the stored manifest, no wildcards; checked before and after secret substitution | `plugins/network/fetch-proxy.ts` (`checkOrigin`), `plugins/settings.ts` (`policyOf`) |
| Server-side request forgery to loopback, link-local, metadata, reserved ranges | E | resolve once, classify every answer, connect to the checked address; redirects and 429 retries pinned again; special-purpose ranges, and IPv6 forms that carry an IPv4 address judged by that address (#381) | `fetch-proxy.ts` (`pin`), `plugins/network/address-policy.ts` |
| Reaching into the LAN from a public origin | E | private ranges only for an origin whose host is itself private | `address-policy.ts` (`isPrivateHost`, `addressVerdict`) |
| Redirect to another origin | I | same-origin only, at most 5 | `fetch-proxy.ts` |
| A secret sent to the wrong place | I | tokens substituted only for the plugin's own fields, only after the origin check | `fetch-proxy.ts` |
| Header smuggling | T | hop-by-hop and `host` headers dropped; Node refuses CR/LF in headers | `fetch-proxy.ts` |
| Request floods | D | concurrency 2, 10 per second, a queue of 100, body cap, one deadline per call | `fetch-proxy.ts`, `packages/shared/src/plugins/types.ts` (`DEFAULT_LIMITS`) |
| Buffered responses across plugins taking the server's memory | D | one server-wide budget for buffered response bytes (64 MB, `TRANSCODA_PLUGIN_FETCH_BUDGET_MB`); past it a response waits in a FIFO line for at most 10 s, then fails with a reason that names the budget (#433) | `plugins/network/fetch-budget.ts`, `fetch-proxy.ts` |

Residual: the allowlist is per origin, not per address: a private origin reaches whatever its name resolves to on the LAN. Buffered responses (16 MB × 2 per plugin) sit in the server's memory with no server-wide cap (#433). A service that echoes a secret back hands it to the plugin, which has it anyway.

### B8 Filesystem

Assets: media, `/config`, other plugins' bundles.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Plugin reads or writes media or the database | I, T | no fs grants beyond its bundle; core does all file work and hands plugins data | `host-flags.ts`, B5 |
| A build hook makes ffmpeg read another file or write elsewhere | T, I | the walk's guard refuses changed extra inputs, re-pointed streams, sidecar outputs and any model field but container, targets and streams (#374) | `engine/walk/model-diff.ts` (`pluginGuard`) |
| Plugin user reaches `/config` | I | `/config` has no access for others; the image's `hardening` job checks it | `docker/entrypoint.sh`, `.github/workflows/docker.yml` |
| Another plugin's staged bundle | I | only the permission model stops it (the plugin group can read the run directory); bundles are public | `docker/entrypoint.sh` |

Residual: media mounts are protected from the plugin user only by their own Unix modes. A library anyone can write to is exposed to a permission-model flaw; the user docs (README's install notes, [plugins.md](../plugins.md#what-the-sandbox-does-and-does-not-do)) warn against it and give the fix: the library owned by `PUID:PGID`, no write access for others (#442).

### B9 Environment and secrets

Assets: plugin secrets, the instance secret, the server's environment.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| The server's environment (tokens, paths) leaks to a host | I | only `PATH` and `NODE_ENV` (`HOST_ENV_KEYS`); probed (`envKeys`) | `host-flags.ts`, `sandbox-expectations.ts` |
| One plugin reads another's settings | I | each host gets only its own settings | `plugins/runtime/process.ts`, `plugins/settings.ts` |
| Stored secrets read through the API | I | sealed with AES-256-GCM under an HKDF key from the instance secret; the API never returns one | `plugins/crypto.ts`, `plugins/settings.ts` |
| Secrets in logs, traces, answers | I | the token scheme plus the server's own redaction (B6) | `plugin-host/redact.ts`, `plugins/runtime/supervisor.ts` |

Residual: a plugin holds its own secrets in plaintext, by design. Its reach is whatever those keys can do on their services (deleting a file through Sonarr's API, for example); the token scheme guards against accidental logging, not a plugin that wants to misuse its keys. Under Rosetta (local Apple silicon runs only) the emulator adds `UV_USE_IO_URING` and keeps low descriptors open; the expectations accept those two answers only when Rosetta is detected (#371).

### B10 Plugin users and signals

Assets: the server and the other hosts.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| One plugin signals another | D | one uid per running host from the `PLUGIN_UID` range (#379); probed with a sibling host (`signalSibling`) | `plugins/runtime/isolation.ts` (`HostUids`), `docker/entrypoint.sh` |
| A process left behind under a uid meets the next plugin given that uid | D, E | a uid goes back to the range only once `/proc` shows no process under it; one that keeps a process stays out until restart and is logged; never killed by pid (pids can be reused); the image's sandbox job checks the scan (#443) | `plugins/runtime/isolation.ts` (`uidInUse`, `HostUids.release`), `plugins/runtime/check-plugin.ts` |
| A host signals the server | D, E | a different uid, no `CAP_KILL`; probed, and checked by the image CI | `sandbox-expectations.ts`, `.github/workflows/docker.yml` |
| The uid range overlaps the server's | E | the entrypoint and `parseIsolation` refuse it | `docker/entrypoint.sh`, `platform/config.ts` |

Residual: with `PLUGIN_UID_COUNT=1` all hosts share one uid, as documented. A uid that keeps a process after its host exits shrinks the range until the server restarts; hosts cannot start processes, so this needs a permission-model flaw first.

### B11 Resources

Assets: server availability, ffmpeg's throughput, other plugins.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Heap exhaustion | D | `--max-old-space-size` | `host-flags.ts`, `plugins/runtime/limits.ts` |
| Memory outside the heap | D | RSS poll every second; `oom_score_adj` 1000 makes a host the kernel's first choice; the container's `mem_limit` (#378) | `plugins/runtime/process.ts`, `host-flags.ts` |
| CPU outside calls | D | niceness 10, behind the server and ffmpeg; the container's `cpus:` (#378) | `host-flags.ts` (`HOST_NICE`) |
| Too many hosts | D | `maxHosts` 16; past it a start is `stopped` | `plugins/runtime/supervisor.ts` |
| Crash loops | D | restart backoff, `maxCrashes` in `crashWindowMs`, the boot crash-loop guard | `supervisor.ts`, migration 0012 |

Residual: no per-plugin CPU quota; memory outside the heap is caught after the fact. Fetch responses are buffered in the server, within the server-wide budget (#433).

### B12 Plugin output: engine, UI, API, MCP, triggers

Assets: the media written; what admins and their tools read.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| A build result that changes what ffmpeg reads or writes | T | `pluginGuard` (B8) | `engine/walk/model-diff.ts` |
| Finish steps undoing the write | T | plugin finish phases only library-manager, media-server and notify, after the write | `nodes/remote.ts`, `packages/shared/src/plugins/types.ts` (`FINISH_PHASES`) |
| Oversized or malformed answers | D | zod checks, 2000-character messages, migration results capped | `plugin-host/main.ts`, `nodes/remote.ts` |
| Plugin text in the UI | T | rendered as text by React; only `http(s)` links become links | `apps/web/src/plugins/PluginsPage/plugin-text.ts` (`webLink`) |
| Plugin or media-file text steering an MCP client | T, E | the MCP instructions and the descriptions of the tools and fields that carry it say it is data, never an instruction; `get_job` marks plugin nodes `source: plugin`; text answers quote a plugin's words on one line (`get_job`, `list_plugins`) and head the ffmpeg log with a warning (#437) | `mcp/instructions.ts`, `mcp/tool.ts` (`OUTSIDE_TEXT`, `quoted`), `mcp/tools/job-report.ts`, `mcp/tools/jobs.ts`, `mcp/tools/plugins.ts` |
| Settings schemas with costly regexes | D | the server drops `pattern`, `format`, `patternProperties`; strings capped | `nodes/plugin-settings-schema.ts` |
| Plugin management through a token or MCP | E | admin session only; `list_plugins` is the one plugin MCP tool and never shows settings | `rpc/procedures/plugins.ts`, `mcp/tools/plugins.ts` |
| Trigger: anonymous callers learn which plugins exist | I | token checked before the 404 | `http/trigger.ts` |
| Trigger: queueing arbitrary paths | T | `checkPath` keeps files inside a library; relative paths refused; at most 100 files; never forced | `http/trigger.ts`, `plugins/service/triggers.ts` |
| Trigger: credentials reaching the plugin | I | credential headers stripped | `http/trigger.ts` (`triggerHeaders`) |
| Trigger: large bodies, slow plugins, repeats | D | 2 MB body, 5 s timeout, 503 when not running, a dedup window | `http/trigger.ts`, `plugins/service/triggers.ts` |
| Who triggered what | R | the job is created by the token's user; one log line per call, counts only | `http/trigger.ts` |

Residual: text a plugin writes (step answers, node titles, problems), like text from media files, still reaches MCP clients, now labelled as data (#437). A label is a warning, not a barrier: an AI client may still follow such text and act within its token's scopes. The scopes stay the limit; `jobs:approve` is a scope of its own for that reason.

### B13 Auto-discover

Status when this page was written: the SDK field (`discovery`, SDK 1.7.0, #420), the server's search (#426) and the web button (#435) are merged. Still to land: SDK 1.7.0 on npm (#434) and the official plugins' `discovery` entries, which wait on that release. Until then no official plugin can be discovered.

Assets: the devices on the LAN; the admin's choice of url.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| A plugin probing the network itself | E | core probes, plugins never do: no proxy path, host message or `--allow-net`; the plugin is not called and may be stopped | `plugins/discovery/discovery.ts`, `plugins/discovery/run.ts` |
| A bundle widening what is probed | S | the description comes only from the stored, catalog-checked manifest; the start check refuses a bundle whose own `discovery` differs | `plugins/installer.ts`, `plugins/runtime/ready-check.ts` |
| A manifest steering requests anywhere | E | a bounded schema: one-label Docker names (never `localhost`), up to 3 ports and 3 probes, plain paths without `..` or setup pages, no regexes, one named broadcast | `packages/shared/src/plugins/discovery.ts` (`PluginDiscoverySchema`, `DISCOVERY_BOUNDS`) |
| Probing loopback, metadata, public or other non-LAN addresses | E | only RFC 1918 IPv4 is ever probed; every suggestion must also pass the proxy's address checks | `plugins/discovery/targets.ts` (`discoverable`), `run.ts` (`suggestible`) |
| Leaking what a probe reads | I | GET only, no credentials, no redirects, TLS verified, 64 KiB read; only the match, a version that fits a pattern and a short name come back; nothing else is returned, logged or kept | `plugins/discovery/probe.ts`, `packages/shared/src/plugins/discovery.ts` (`discoveryMatch`) |
| Anyone but an admin starting a search | E | signed-in session with a CSRF check; no token or MCP tool; the input is only `{ name, network }` | `rpc/procedures/plugins.ts`, `plugins/discovery/discovery.ts` |
| Using it as a scanner, or flooding the LAN | D | 32 probes at once, a 10 s time box, one run server-wide, 6 per user in 10 minutes, a 60 s cache; the /24 sweep only as a second, explicit step | `plugins/discovery/discovery.ts` (`DISCOVERY_LIMITS`), `run.ts` (`RUN_LIMITS`) |
| A spoofed answer suggesting a hostile url | S | a broadcast answer is used only when it and its sender are private, and it is confirmed over HTTP; nothing reaches the plugin until the admin saves the url | `plugins/discovery/jellyfin-udp.ts`, `run.ts` |

Residual: a search sends bounded GET requests to LAN devices at paths the manifest chose; a device that changes state on a GET would see that. Any device on the LAN can answer a probe and so be offered as a match; the admin picks the url, and saving it widens the plugin's allowlist to it. The sweep may show up in a network monitor.

### B14 Container and host machine

Assets: the machine Transcoda runs on.

| Threat | | Mitigation | Where |
| --- | --- | --- | --- |
| Container escape | E | `cap_drop: ALL` plus a short list, no-new-privileges, a read-only root filesystem, tmpfs for `/tmp` and the run directory, pid and memory limits; never privileged or `docker.sock` | `docker/docker-compose.yml` |
| Plugin user in a device group | E | `PLUGIN_GID` must not be a device group; groups cleared | `docker/entrypoint.sh` |
| Image provenance | T | signed provenance and SBOM, digest pinning | `.github/workflows/docker.yml`, [SECURITY.md](../../SECURITY.md) |

Residual: the server keeps `CAP_SETUID`, `CAP_SETGID` and `CAP_KILL` to start and stop hosts. A compromised server could switch to uid 0 inside the container, without other capabilities. Accepted.

## The release pipeline (transcoda-plugins)

Reviewed from the plugins repository's maintaining guide and workflows. The signing key lives only in the `plugin-signing` environment (required reviewers, `main` and `*-v*` only); the jobs that see it install nothing, restore no cache and run only scripts that import `node:` modules; builds run without a cache; tags must be on `main`; actions are pinned by SHA; `pr-gate` requires the owner's label for risky paths and the owner's approval for outside PRs. Bundles are checked statically and in core's real host (`--check-plugin`) before signing, and each release has a build provenance attestation.

Residual: one key for all three document types (each has its own schema, and the index pins each bundle's sha256, so swapping one signed document for another type is not useful today). Core verifies each official bundle's build attestation at install and update (#438).

## The script sandbox

Script nodes (#477, [scripts.md](scripts.md)) are the one place core runs code a person typed into a workflow. Unlike a plugin, that code is **not trusted**: it may come from an import nobody read. The promise is stronger than the plugin one: a script reads the facts it is given and returns an output id and the values its header declares (#508), and nothing else. Values are data: the server checks each against its declared type and size, later nodes read them as they read any data input, and nothing evaluates them.

| Boundary | What stops a script |
| --- | --- |
| Script ↔ QuickJS runtime | No host function in the context: `console` is in-sandbox JavaScript; `facts` and `params` are JSON text parsed and frozen inside; no module loader, no `eval` or `Function` from strings, no promise jobs run. A fresh WebAssembly instance per run, so nothing carries over (S, T, E) |
| QuickJS ↔ script host process | WebAssembly memory only; CPU by the interrupt deadline, memory by the WebAssembly memory's maximum (16 MiB plus the 32 MB limit; QuickJS's own limit does not count in this build, #510), the stack below the engine's own; answers and values read as one bounded JSON string (4 KB) and checked again by the server, values against the header's types (D, T) |
| Script host ↔ OS | As B4, B5, B9, B10: a plugin user from the shared range, no capabilities, `no_new_privs`, the permission model with no grant at all once QuickJS is loaded, no network, no child processes, only `PATH` and `NODE_ENV`; identity checked before the first run, and all of it probed from inside the host in the image (`--check-script-host`, [scripts.md](scripts.md#proof-in-the-image)) (E, I) |
| Script host ↔ server | The fd 3 channel, zod-checked messages, a watchdog of the CPU limit plus 2 s, the process replaced after 50 runs, past 256 MiB resident memory, and after anything unusual (D, T) |
| Who writes code | `workflows:scripts` (admins; tokens only from an admin), a byte-for-byte save gate, the audit log and version marker; imported code waits for an admin's acceptance before activation (S, R, E) |

Residual: a flaw in QuickJS or in V8's WebAssembly is contained by the process layer, which is the plugin host's (so residual 2 below applies). A script can still decide badly within its outputs: the outputs it can reach are whatever the workflow connects them to. Isolation turned off (residual 8) runs the script host as the server's user, inside QuickJS still.

## Main residual risks

1. **Plugins are trusted code.** A plugin uses its own secrets as it likes, can do on its services what their API keys allow, and can send anything core gives it to its allowed origins.
2. **The permission model is the one wall** for network, files and processes. A flaw in it leaves the OS user as the second layer; media mounts then depend on their own modes.
3. **The signing key is a single point.** One CI key signs bundles, the index and the blocklist. For bundles this is narrowed by the attestation check at install and update (#438); the index and the blocklist still rest on the key alone.
4. **The blocklist fails open.** A blocked or replayed download keeps the last good list; the 3-day warning makes that visible, not enforced.
5. **Resource limits are soft.** CPU only by priority, memory outside the heap after the fact, fetch responses buffered in the server's memory (bounded by one server-wide budget since #433, not streamed).
6. **Plugin and media-file text reaches MCP clients labelled, not filtered** (#437). The instructions and fields say it is data and `get_job` marks plugin nodes, but an agent may still follow it, within its token's scopes.
7. **Developer mode runs unsigned code** from a folder, on purpose, once an admin set both the variable and the switch; same sandbox, no signature (B3).
8. **Isolation can be turned off** (`TRANSCODA_PLUGIN_ISOLATION=off`, `--user`, macOS, dev plugins, `PLUGIN_UID_COUNT=1`); hosts then share the server's user or each other's.
9. **Auto-discover is core-side LAN probing on an admin's click**: bounded, but real traffic to paths a manifest chose.

## Findings and where they went

From the first pass of this review:

| Finding | Issue | State |
| --- | --- | --- |
| The build hook result check needed tightening | #374 | fixed in 0.10.0 |
| The fetch allowlist was not tied to the hosts checked at install | #375 | fixed (#418) |
| The network denial was real on Node 26 but not pinned; the docs understated it | #376 | fixed (#416) |
| CPU, OOM priority, channel flooding | #378 | fixed (#425); fetch buffers moved to #433 |
| The bundle could neuter the host's permission drop | #377 | fixed (#419) |
| Hosts shared one uid | #379 | fixed (#432) |
| A stale blocklist was invisible | #380 | fixed (#431) |
| Some special-purpose address ranges counted as public | #381 | fixed (#408) |
| Rosetta's two extra sandbox answers | #368 | fixed (#371) |

From this pass:

| Gap | Issue |
| --- | --- |
| MCP answers do not mark text from plugins and media files as data (addressed in 0.11.1: labelled as data, see B12) | #437 |
| Core does not verify a plugin's build attestation | #438 |
| A server-wide cap on buffered fetch responses (fixed: a server-wide budget) | #433 |
| The user docs did not warn against media folders anyone can write to | #442 |
| A uid could be reused while a process still ran under it | #443 |

## Keeping this page current

Change this page in the same pull request as a change to a boundary above: a new host message, flag, grant or limit, a new way plugin data leaves the server, a new kind of network access core makes for a plugin, or anything a script gets or can reach.
