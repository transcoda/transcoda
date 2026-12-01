# @transcoda/sdk

The plugin SDK (version `1.9.0`), on npm as [`@transcoda/sdk`](https://www.npmjs.com/package/@transcoda/sdk): `npm install --save-dev @transcoda/sdk zod`. Plugins bundle it, so it is a dev dependency; a bundle has no runtime `dependencies`. The author guide (manifest, limits, secrets, finish phases, dev mode, releasing, the security promise) is [`docs/plugin-sdk.md`](../../docs/plugin-sdk.md). `@transcoda/sdk/testing` holds the test helpers.

## Verifying the package

`@transcoda/sdk` is published only from this repository's `sdk-publish.yml`, through npm trusted publishing with provenance: npm holds a signed SLSA build provenance for every version, naming the repository, the workflow and the `sdk-v<version>` tag it was built from. To check what you installed:

```sh
npm audit signatures                         # every installed package: registry signatures and attestations
npm view @transcoda/sdk@1.9.0 dist.attestations   # this version's provenance (predicate https://slsa.dev/provenance/v1)
```

`npm audit signatures` should report `@transcoda/sdk` under "verified attestations". The provenance it checks names `https://github.com/transcoda/transcoda`, `.github/workflows/sdk-publish.yml` and `refs/tags/sdk-v<version>`; a version without provenance, or with another repository or workflow, did not come from us. The only official package is `@transcoda/sdk` on npm; look-alike names (other scopes, `transcoda-sdk`) are not ours.

## Surface

- `definePlugin({ name, version, sdk, integration?, icon?, nodes, triggers?, hooks?, setup? })` — identity; throws `TypeError` when `sdk` is missing, `nodes` is not an array, `icon` is not SVG markup of at most 16 KiB, a node type does not start with `<name>:` (the bare plugin name, not the npm name), or a finish node uses phase `render`, `gate` or `write` (only core renders and writes files).
- `pluginManifest(plugin)` — name, version, sdk, node types, integration id or `null`, trigger ids, declared hook names, and (since 1.3.0) `network`: `pluginNetwork(integration)`, the integration's `allowedOrigins` as `{ origin }` and `{ setting, label }` entries (the label is the setting's description up to its first comma, else the key; `[]` without an integration). Transcoda shows it before install. Since 1.7.0 also `discovery`, the integration's `discovery` (`integrationDiscovery(integration)`), when it has one.
- `defineNode({ type, version, kind, settings, decide | build | finish | data | run, finishPhase, ... })` and `nodeMetadata(def)`. A `finish` node must declare `finishPhase` (`library-manager`, `media-server` or `notify` for plugins); `damagedOnly: true` (finish nodes only) limits it to a Damaged side. An output port's optional `shownWhen: { setting, equals }` shows the port only while that setting deep-equals `equals` (`portShown` in `@transcoda/shared`). Node settings may not contain a secret (`format: 'password'`): secrets live in the integration settings.
- `defineIntegration({ id, title, settings, allowedOrigins, test, requires? })`. `test` returns `{ ok: true, message, version?, warnings?, roots? }` or `{ ok: false, kind, message }`; `roots` (since 1.2.0) lists the folders the service keeps media in, as it sees them, and Transcoda warns about any that its path mappings do not place inside a library. `allowedOrigins` entries are `'$settings.<field>'` (a setting of the schema) or an origin literal such as `'https://api.example.com'`. Setting helpers: `url()`, `secret()` (may be optional, never nullable), `pathMappings()`, `allowInsecureTls()`. `secretPaths(schema)` lists the top-level secret keys. Settings schemas are not recursive.
- Since 1.7.0 `defineIntegration` takes an optional `discovery` (`IntegrationDiscovery`): `{ setting, hostnames?, ports, scheme?, probes, version?, name?, broadcast? }`, how Transcoda can find the service on the network and which url setting a find fills. Data only; Transcoda does the probing. Bounds: at most 8 `hostnames` (one lower-case DNS label each, not `localhost`), 1 to 3 `ports`, 1 to 3 `probes` (`{ path, status?, json?: [{ field, equals? | present? }], bodyIncludes?, read? }`, at least one not `read`), `broadcast` only `'jellyfin'`; `setting` must be a `url()` setting listed as `'$settings.<setting>'` in `allowedOrigins`. Details: [`docs/plugin-sdk.md`](../../docs/plugin-sdk.md), "Finding the service on the network".
- `defineTrigger({ id, title, description, icon, settings, auth, handle })`; `handle` returns `files`, `ignore` or `test`.
- `PluginContext` (every hook gets it as `ctx.plugin`; integration `test`, hooks and `setup` get it directly): `settings` (decrypted integration settings), `fetch` (only to the integration's allowed origins; throws `FetchRefused`, `FetchTimeout`, `FetchRateLimited` or `FetchFailed`; classify with `fetchErrorKind(e)`, never `instanceof`, since the host and each bundle carry their own SDK copy), `paths` (`toRemote`/`toLocal`, longest segment-aware prefix of the user's path mappings), `cache` (`get`/`set` with a ttl, bounded), `lang`, `log`, `dryRun`, `job`.
- Finish nodes return `{ kind: 'plugin', description, required }` from `finish`; the other `FinishAction` kinds are core's (since 1.4.0 core's `size-gate` action may carry `belowMinimum`); `run(ctx, settings)` does the work after the write and returns `{ ok: true, message, output? }` or `{ ok: false, message, retryable?, output? }`. Since 1.5.0 a `notify` step behind core's Approval Waiting output runs while the result waits: `ctx.outcome` is `'waiting'` and `ctx.approval` is `{ expiresAt, reminder }` (`null` elsewhere).
- Since 1.6.0 a finish node may declare two or more file outputs (a finish node's outputs must be file outputs) and `run` may answer with `output`, the id of the one the file leaves by: only the steps wired to it run. Without `output`, `ok: true` takes the first output and `ok: false` none; a node with one output or none ignores it. Only later finish steps may follow, under the phase rules.
- A build hook may change the model's `container`, `targets` and `streams`; the walk fails a hook that changes any other field, ffmpeg's global and input options (`globalArgs`, `inputArgs`) among them.
- Since 1.6.0 a video `StreamPlan` in convert mode may carry `videoFilters: { deinterlace?, crop?: { width, height, x, y }, scale?: { width, height } }`, the picture changes core's Encode video planned (deinterlace, then crop, then scale; whole, even pixels). A build hook may read or change them; the render refuses values that are not whole, even pixel counts.
- Since 1.6.0 an audio `StreamPlan` in convert mode may carry `loudness: { integrated, truePeak, range }` (`LoudnessTarget`), the targets of core's Encode audio for a loudness-normalized track. The engine measures the source track in a first pass and normalizes in the encode. A build hook may read it or drop the stream, but the walk fails a hook that adds or changes it.
- Since 1.9.0 a video `StreamPlan` in convert mode may carry `targetVmaf`, the VMAF score (0–100) core's Encode video aims at in its VMAF mode. Its `quality` is then null in the build: the engine finds the quality before the encode, by encoding short samples with the stream's encoder and scoring them. A build hook may read, change or clear it.
- Since 1.6.0 a `BuildModel` may carry `sidecarOutputs` (`SidecarOutput[]`): subtitle tracks of the source that core's Extract subtitles to files writes next to the video (`sourceIndex`, the `file` name such as `Example Show S01E03.en.forced.srt`, `codec`, `format`, `ifExists`, `label`). A build hook may read them, but the walk fails a hook that adds, removes or changes one.
- Hooks (`onJobDone`, `onJobFailed`, `afterReplace`) are best effort and never change a job.

## Compatibility

A plugin declares the SDK majors it supports (`'^1'`, later `'^1 || ^2'`); core loads a plugin if `semver.satisfies(SDK_VERSION, range, { includePrerelease: true })`; a plugin bumps its own major when it drops an SDK major. Core bumps the SDK major only when a hook signature or context field changes incompatibly; additive fields are minors. The manifest (`definePlugin`'s `sdk`, `name`, `version`) is read from the bundle's default export and compared with the installed `.manifest.json` before `setup` runs.

## Limits

Each plugin runs in its own sandboxed process: call timeout 30 s (decide, build, finish, data), 5 min for a finish `run`, 20 s for `test()`, 5 s for a trigger `handle`, 60 s to start, 30 s for hooks; heap 128 MB, killed at 256 MB RSS; restart backoff 1 s doubling to 60 s, given up after 3 crashes in 10 min; IPC message cap 16 MB; fetch: default 15 s (cap 5 min), 2 concurrent, 10 requests/s, one honored `Retry-After`, same-origin redirects only, response body cap 16 MB; bundle at most 32 MB.

## Testing helpers (`@transcoda/sdk/testing`)

- `fakePluginContext({ settings, responses, mappings, dryRun })` — `fetch` answers from a script (`match: { url: string | RegExp, method? }`, consumed in order); an unscripted call throws a `failed`-kind error (a plain `Error` with `name` and `kind`, like a bundle sees the host's). Exposes `calls` and `logs`.
- `fakeHookContext(partial?)` — a complete `DecideContext` (clock `now` included, so tests need not patch it): a probe with one hevc video and one aac `eng` audio stream, file `/media/a.mkv`. It is also a valid base for build, finish, data and run contexts.
- `runDecide`, `runBuild`, `runFinish`, `runData`, `runFinishRun(node, ctx, settings)` — parse the settings with the node's schema (throwing on failure) and call the hook. `runTrigger(trigger, ctx, request, settings)`, `runTest(integration, ctx)`.
- `runDiscoveryMatch(discovery, answers)` (since 1.7.0) — judges a `discovery` against recorded answers keyed by probe path (`{ status?, body }`, the body as text or JSON) with Transcoda's own matcher: `{ match, version, name }`, version and name only when they pass Transcoda's checks.

## Command line (since 1.8.0)

`npx @transcoda/sdk create <name> [--template notify|media-server|condition] [--dir <folder>]` (the package's `transcoda-plugin` bin) writes a new plugin project: the plugin and a test per node, a tsdown build to one self-contained bundle, `npm run dev`, a `README.md`, an `AGENTS.md` for coding agents and a GitHub release workflow. Details: [`docs/plugin-sdk.md`](../../docs/plugin-sdk.md), "Starting a plugin".

## Developer mode

`TRANSCODA_PLUGIN_DEV_DIR=/abs/folder` plus **Developer mode** in Settings → Plugins (off by default; a signed-in session only, never an API token or MCP) loads the unsigned bundles in that folder, marked Development, and reloads one when it changes. They run in the same sandbox as installed plugins (own process, own plugin user, a staged copy); a bundle with the name of an installed plugin is refused, never loaded in its place. Details: [`docs/plugin-sdk.md`](../../docs/plugin-sdk.md), "Developer mode".

`TRANSCODA_DEV_PLUGINS=/abs/a.js,/abs/b.js` (for working on Transcoda itself) loads bundles from arbitrary paths: under Node's permission model with the usual limits (read grant for that file), but not isolated (they run as the server's user, never checksum- or signature-checked, never blocklisted); `TRANSCODA_PLUGIN_INSPECT=1` adds `--allow-inspector --inspect` to the host. Both are refused when `NODE_ENV=production`.
