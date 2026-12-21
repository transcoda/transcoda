# Writing a Transcoda plugin

For plugin authors. The SDK is `@transcoda/sdk` (version `1.14.0`; the surface is frozen for 1.x and the full reference is [`packages/sdk/README.md`](../packages/sdk/README.md)). To start a plugin, `npx @transcoda/sdk create <name>` (see [Starting a plugin](#starting-a-plugin-create-sdk-18)); to try it in Transcoda as you build it, [Developer mode](#developer-mode). A plugin is one self-contained JavaScript file, built from TypeScript (or, for a simple REST integration, a [declarative](#declarative-plugins-sdk-111) JSON document), that Transcoda installs into `/config/plugins` and runs in its own sandboxed process. Official plugins live in the separate `transcoda-plugins` repository; its `plugins/example` is the smallest working one. Install the SDK from npm with `npm install --save-dev @transcoda/sdk zod` (plugins bundle it, so it is a dev dependency).

## What a plugin is

`definePlugin` default-exports the plugin from the bundle:

```ts
import { defineNode, definePlugin } from '@transcoda/sdk';
import { z } from 'zod';

const extensionIs = defineNode({
  type: 'example:extension-is',        // always <plugin>:<node>; core's own types start with core:
  version: 1,
  kind: 'condition',
  title: 'Extension wanted?',
  description: 'Branches on the file extension.',
  icon: 'file',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [
    { id: 'pass', label: 'Yes', type: 'file' },
    { id: 'else', label: 'No', type: 'file' },
  ],
  settings: z.object({ extensions: z.array(z.string()).default(['mkv']) }),
  async decide(ctx, settings) {
    const extension = ctx.file.path.split('.').pop() ?? '';
    return settings.extensions.includes(extension.toLowerCase())
      ? { port: 'pass', reason: `.${extension} is wanted` }
      : { port: 'else', reason: `.${extension} is not wanted` };
  },
});

export default definePlugin({ name: 'example', version: '1.0.0', sdk: '^1', nodes: [extensionIs] });
```

**Two-way branches read Yes and No.** A condition has two outputs with the ids `pass` (the condition holds) and `else` (it does not). Keep these ids: they are stored in saved graphs, and `decide` returns one of them as `port`. What people read is the label: Transcoda shows a `pass` port as **Yes** and an `else` port as **No** (editor ports and tooltips, edge names, the Decisions list and validation messages), so title a condition like a question ("Extension wanted?", "Already HEVC?"). A port whose label is the generic "Pass" or "Else" (what older plugins declare) is shown as Yes or No too. A label you choose yourself ("Matches", "Other") is kept as you wrote it, in the editor and in messages; the Decisions list still words such a decision Yes or No from the port id.

A plugin provides nodes (`defineNode`), optionally one integration (`defineIntegration`: the settings form, the allowed network origins and a `test()`), triggers (`defineTrigger`, see "Triggers" below), hooks (`onJobDone`, `onJobFailed`, `afterReplace`) and a `setup(ctx)` that runs once when its process starts.

Plugins do the thinking, Transcoda does the file work. A node receives data (the probe, the file's path, size and mtime, the values on its input data ports) and returns a decision or a plan; it never opens, writes or deletes a media file, and it has no access to the database. Decisions are `decide` (a branch), `build` (a change to the stream plan), `finish` (what to do after the file is ready) and `data` (a value on a data port). A finish node returns `{ kind: 'plugin', description, required }` and does its work in `run(ctx, settings)`, which Transcoda calls **after** the file has been written.

## The manifest and compatibility

The manifest is read from the bundle itself (the default export's `name`, `version`, `sdk`, node types, integration id, trigger ids, hook names; `pluginManifest(plugin)` prints it). In the plugins repository the build also writes `<name>-<version>.manifest.json` next to the bundle and fails when it differs from the package.

- `name` is lowercase kebab-case; `catalog` and `catalogs` are reserved. Every node type starts with `<name>:`. A node type that core or another installed plugin already provides is refused at install (`node type X is already provided by core`).
- `sdk` is a semver range of SDK majors the plugin supports (`'^1'`, later `'^1 || ^2'`). Transcoda loads a plugin when `semver.satisfies(SDK_VERSION, range, { includePrerelease: true })`. The option matters: without it a release candidate such as `1.0.0-rc.1` would not satisfy `^1`. The same check runs in the catalog (the `compatible` flag), the installer, `--check-plugin` and the plugins repo's `host-check`.
- A plugin bumps its own major when it drops an SDK major. Core bumps the SDK major only when a hook signature or context field changes incompatibly; additive fields are minors.
- A bundle whose default export is not a `definePlugin` object (built against SDK 0.x, or a module with only named exports) is refused: the install is rolled back with `plugin crashed on start: crashed: bundle has no plugin default export` and nothing is registered.
- The manifest also lists each node's kind and title (`nodeInfo`), so the Plugins page can show what a plugin adds before it is installed; manifests built before that show the bare node types.
- `network` (SDK 1.3) lists where the plugin may send requests, derived from the integration's `allowedOrigins`: `{ origin }` for a fixed origin, `{ setting, label }` for a `'$settings.<field>'` entry, named by the setting's description up to its first comma (`url().describe('Sonarr URL, for example http://sonarr:8989')` reads "Sonarr URL"), else by its key. `[]` means the plugin makes no requests (no integration, or no origins). There is nothing to write: it is the list `fetch` already enforces. The catalog carries it per version, and the install dialog shows it before install ("Connects to: discord.com", "The Sonarr URL you enter in its settings"); an update that adds a host always asks first. No wildcards: a plugin that needs a host the user chooses takes it from a url setting. The installer refuses a manifest whose list differs from its catalog entry, and a bundle does not start when its own list differs from its manifest or its integration's `allowedOrigins` ask for anything else. `fetch` is allowed exactly the manifest's list. A bundle built with the SDK always agrees with itself, so none of this needs anything from you. Manifests and catalogs from before 1.3 have no list; the dialog says so, and such a build is allowed its integration's `allowedOrigins`.
- `discovery` (SDK 1.7, optional) is the integration's `discovery`, copied as data (see "Finding the service on the network" below). The catalog carries it per version; the installer refuses a manifest whose `discovery` differs from its catalog entry, and a bundle does not start when its own differs from its stored manifest. Manifests without it, and older cores, simply show no Auto-discover button.
- `declarative` (SDK 1.12, only `true`, only for a [declarative plugin](#declarative-plugins-sdk-111)) says the bundle is a declarative document, not code; `pluginManifest(declarativePlugin(document))` sets it and nothing else does. The catalog carries it per version as `declarative`. Transcoda then shows the plugin as "No plugin code: requests only", and holds the claim to the catalog entry and to the bytes: see "Distribution and trust" in that section. Older cores ignore the key.
- `testedWith` (SDK 1.12, optional) lists the exact service builds the release was tested against, per service id: `{ "emby": ["4.9.5.0", "4.10.2.0"] }`. It is release metadata, not something the bundle says: the plugin release writes it from the plugin's recorded test matrix into the manifest file and the catalog entry, and `pluginManifest` never sets it. Service ids are lower-case (`^[a-z][a-z0-9-]{0,31}$`, at most 16), each with 1 to 16 distinct builds of one to four dot-separated numbers (`4.10.2.0`, or `10` for a hosted API's version); a pre-release tag such as `-beta.1` is refused. List only builds from a stable channel: a build from a develop or nightly channel is just numbers too, and Transcoda cannot tell it apart, so it would read as a tested release. The Plugins page groups the builds by minor line, the first two numbers ("Tested with Emby 4.9 and 4.10"), shows the exact builds in the details, and notes a server outside those lines where it learns the server's version (your integration's `test` returning `version`, or Auto-discover's `version` probe). The installer refuses a manifest whose list differs from a catalog entry that carries one, and drops the manifest's list when the entry carries none. Older cores ignore the key.
- `icon` (optional) is the plugin's own mark as SVG markup, at most 16,384 characters, starting with `<svg` (an XML declaration before it is fine). The Plugins page shows it in a 40px tile, as an image only (it is never inserted into the page, so scripts and external references in it do nothing); without one the tile shows a monogram. Ship only a mark you may use: a product's logo is its owner's trademark, and an open-source license for the code does not cover it.

## Finding the service on the network (SDK 1.7)

An integration may describe how its service can be found, so the admin can press **Auto-discover** under its URL field instead of typing the address. The description is data, not code: Transcoda does all of the probing itself, from the stored manifest, and never calls the plugin to discover (it works while the plugin is stopped and before any settings exist). Plugins keep no network of their own, so nothing about the sandbox changes.

```ts
defineIntegration({
  id: 'sonarr',
  title: 'Sonarr',
  settings: z.object({ url: url().describe('Sonarr URL, for example http://sonarr:8989'), apiKey: secret() }),
  allowedOrigins: ['$settings.url'],
  discovery: {
    setting: 'url',                 // the url() setting it fills; must be '$settings.url' in allowedOrigins
    hostnames: ['sonarr'],          // Docker service names to try (at most 8, one lower-case label each)
    ports: [8989],                  // 1 to 3
    probes: [                       // 1 to 3; every matching probe must match, in order
      { path: '/ping', json: [{ field: 'status', equals: 'OK' }] },
      { path: '/login', bodyIncludes: '<title>Login - Sonarr</title>' },
      { path: '/Content/manifest.json', read: true },  // read only for the name below
    ],
    name: { probe: 2, field: 'name' },  // optional; `version` works the same way
  },
  async test(ctx) { /* … */ },
});
```

- `scheme` is `'http'` (default) or `'https'`. `broadcast: 'jellyfin'` adds Jellyfin's UDP discovery; it is the only broadcast, and no plugin can send a payload of its own.
- A probe is a `GET` of `path` (absolute, at most 128 characters, no `..`, no fragment) without credentials, cookies or redirects. It matches when the status is `status` (default 200), every `json` check holds (`equals`: the field's value as text; `present: true`: the field holds a string, number or boolean; at most 4 checks, dotted paths such as `data.name`) and the body contains `bodyIncludes` (a literal, at most 80 characters; Transcoda runs no plugin regex). A probe with `read: true` is never a matcher: it is fetched only after the others matched, for `version` or `name`.
- Only paths that answer without an API key make sense, and a probe must never name a page that can hold one (`/initialize.json` and the like are refused). Nothing of an answer leaves Transcoda's discovery except whether it matched, a `version` that looks like a version (`1.2.3`, `v4.0.20.3014`, `2.4.1-beta.2`) and a `name` of at most 64 printable characters that does not look like a key. `checkIntegration` refuses anything outside these bounds, and Transcoda checks them again.
- Test a description against recorded answers with `runDiscoveryMatch(discovery, { '/ping': { body: { status: 'OK' } }, … })` from `@transcoda/sdk/testing`; it uses the matcher Transcoda runs.
- How Transcoda searches (Docker names first, then the Docker host, the broadcast, and the local network only when the admin asks) and what it never touches is in [`plugins.md`](plugins.md).

## Node versions and migrations

A node bumps `version` when its settings shape or behavior changes. `migrations` must link every version the plugin shipped to the current one within a plugin major (`from → to` steps, each with a `risk` and a `note`). The manifest announces each node's version and its links (`nodeVersions`), so the catalog and the Plugins page can reason without starting a bundle.

The plugin host migrates settings at call time: a call carries the pinned `nodeVersion`, and the host walks the `migrations` chain to the current version before the hook runs (a chain that is missing, ambiguous or overshoots fails the call with `no migration path from v1 to v3 for <type>`, and the hook does not run). Steps must be synchronous and their result must validate against the current settings. The host also answers a `migrate` message (`nodeType`, `from`, `settings`) with the migrated, validated settings (at most 256 kB). Migration code never runs in core. A workflow pinned to an older node version keeps running when the path to the current version has only `safe` steps: core cannot validate those settings (it only knows the new schema), so it passes them as stored, the call carries the pinned version and the host migrates and validates them at call time. A path with a `behaviour` step is held like a core node's: the version reads `plugin update changes behavior of <node>; review and activate a new version`, is not runnable, and nothing runs it until a person activates the new version the update wrote. After an install, update, enable or server start, core asks the host to `migrate` the plugin's nodes in each workflow's newest version and saves the result as a new version (the active version is never touched); the Update dialog (`plugins.updateCheck`) lists beforehand the workflows an update would break or give a version to review.

`risk: 'behaviour'` makes Transcoda write a new workflow version that a person must activate. Dropping a version from `migrations` is a plugin major bump: active versions that pin it cannot run until a person activates a newer workflow version (the Plugins page lists them before the update).

## Settings forms and supported shapes

Transcoda draws the settings form of every node and integration from its `settings` schema: one field per top-level setting, labelled from `.describe()` (`'Bitrate (kbps); unset keeps the source'` reads "Bitrate", unit "kbps", with the rest as a hint). How defaults, Advanced, secrets, migrations and server messages behave in the form is in [settings-forms.md](settings-forms.md).

These shapes get a real control: `z.boolean()`, `z.number()` (a slider too when both bounds are at most 100 apart), `z.string()`, `z.url()` and `url()`, `secret()`, `z.enum([...])` and a union of string or number literals, `z.array(z.string())`, `z.array(z.enum([...]))`, `z.array(z.number())`, a nested `z.object({...})` (a group of fields), `z.array(z.object({...}))` (a row per entry), a `z.discriminatedUnion` (a choice of variant, then its fields), `pathMappings()` and `allowInsecureTls()`, each also with `.optional()`, `.default()` or `.nullable()`. A server message for a nested path (`server.port`, `rows.1.to`) shows under that inner field. A required `.nullable()` setting without a default stores `null` when it is emptied, and has a "Set to none" button. Only a union of different types (`z.union([z.string(), z.number()])`) and a `z.record()` are edited as raw JSON, which works but reads poorly. A setting can show only while another one has a value with `.meta({ 'x-transcoda-show-when': { notify: true } })` (a string, number or boolean, or a list of them for any of several values; a list needs Transcoda 0.14 or later); the hidden value is kept and still validated, so ignore it in your hooks when it does not apply. `.meta({ 'x-transcoda-advanced': true })` puts a setting under the form's closed "Advanced", for tuning most people leave alone.

## Limits

Each plugin has its own process. Transcoda applies these limits (defaults; stored overrides exist as `plugins.limits.<key>` rows in the `settings` table). The call timeout for `decide`, `build`, `finish` and `data` is changed under Settings → Plugins and applies to the next call; the others have no UI:

| What | Limit |
| --- | --- |
| A `decide`, `build`, `finish` or `data` call | 30 s |
| A finish `run` | 5 min |
| `test()` of the integration | 20 s |
| A trigger `handle` | 5 s |
| Process start (import, `setup`) | 60 s |
| A hook (`onJobDone`, `onJobFailed`, `afterReplace`) | 30 s |
| Heap | 128 MB (`--max-old-space-size`); the process is killed at 256 MB RSS (`rssMb`, at most 2048) |
| Plugins running at once | 16 (`maxHosts`, at most 256); a plugin started past it is `stopped` with `too many plugins running (at most 16); …` and is not retried until someone enables or restarts it |
| A canceled call (a job was canceled) | the host gets 5 s (`cancelGraceMs`, never past the call's own timeout) to stop; a call still running then kills the process, which restarts |
| Restart after a crash | 1 s, doubling to 60 s, back to 1 s after 5 min stable; given up (state `stopped`) after 3 crashes in 10 min |
| One IPC message | 16 MB |
| Messages to Transcoda | 32 MB at once, then 4 MB per second: past that, Transcoda reads the process's messages more slowly and its sends wait |
| A log message (`ctx.plugin.log`) | 65,536 characters; the rest is cut and marked `... [truncated]` |
| CPU and memory pressure (Docker image) | the process runs at niceness 10, below Transcoda and ffmpeg, and with the highest OOM score (`oom_score_adj` 1000), so when the container runs out of memory the kernel stops a plugin first |
| Bundle | 32 MB |
| `ctx.plugin.fetch` | default 15 s per request (at most 5 min), 2 requests at a time, 10 requests per second, one honored `Retry-After`, same-origin redirects only, response body at most 16 MB, all plugins' buffered responses at most 64 MB together (waits up to 10 s for room) |

A call that exceeds its limit kills the process; the call fails (retryable once for a job's decide, build and finish) and the supervisor restarts the plugin. A `stopped` plugin stays stopped until someone presses Enable (or Restart) on its card; its nodes show "plugin not running" in the editor, and a workflow whose **active** version uses one cannot run until the plugin is back (`jobs.queue` is refused with `PLUGIN_UNAVAILABLE`, a queued job fails at start naming the plugin).

## `ctx.plugin`

Every hook receives the plugin's context as `ctx.plugin`; the integration `test`, the hooks and `setup` receive it directly.

- `settings`: the integration settings, with secrets already decrypted (this is the only place a secret exists inside the process). If the stored settings no longer parse against the plugin's schema, the raw object, so `test()` and `setup` can report it.
- `fetch(input)`: the only way out. It reaches only the integration's `allowedOrigins`; failures throw `FetchRefused`, `FetchTimeout`, `FetchRateLimited` or `FetchFailed`; classify them with `fetchErrorKind(e)` (returns `'refused' | 'timeout' | 'rate-limited' | 'failed'`, or `null` for any other error), never with `instanceof` (the host and each bundle inline their own copy of the SDK, so the classes differ). An answer is a failure only when the request did not complete: any status, 4xx and 5xx included, comes back as the response. `accept` says how its body is read: `'json'` (the default) parses it, `'text'` gives it as a string, `'none'` gives `null`. With `'json'`, a 2xx answer that is not JSON throws `FetchFailed`, while an error answer that is not JSON (a plain-text 401, an HTML 404 page) comes back with its status and its body as a string (Transcoda 0.13.0 and later; before, it threw `FetchFailed` too). See "Secrets and `fetch`" below.
- `paths.toRemote(localPath)` / `paths.toLocal(remotePath)`: the user's path mappings (for example `/data/shows` in Sonarr is `/shows` here), longest segment-aware prefix wins.
- `cache.get(key)` / `cache.set(key, value, ttlMs)`: a small in-process cache, at most 1,000 entries and 8 MB; a value over the byte cap is silently not stored.
- `lang`: language-name normalization (`'Japanese'` to `'ja'`).
- `log(level, message)`: forwarded to Transcoda's log tagged with the plugin name (secrets redacted); the process's stdout and stderr are forwarded too, at most 100 lines per second.
- `dryRun`: true when the job is a dry run. A finish `run` is never called for a dry run; hooks never fire for one.
- `job`: `{ id, attempt }` where there is a job.

## Secrets and `fetch`

Integration settings can hold secrets (`secret()` fields, stored encrypted with a key derived from `secret.key`). Rules the host and the server apply:

- A secret reaches the plugin process once, at `init` and when settings change. After that nothing secret crosses the process boundary, with one exception: inside a `fetch` message. Inside the process the host replaces every secret in a `fetch` input by a placeholder token, and Transcoda's own fetch proxy substitutes the real value of **that plugin's own** secret fields, after the origin check, into the url, headers and body of that request (and into same-origin redirect re-sends), and nowhere else. A token naming a field that is not a secret field of the plugin refuses the request. The proxy treats the substituted request as secret material: it never appears in a log, a trace reason, a finding, a problem, an API response or an MCP answer.
- For authentication use the structured `auth` of `fetch` (`{ basic }`, `{ bearer }`, `{ header }`, `{ query }`); the server encodes it after substitution. A `:` in a Basic username is refused.
- Secrets are redacted by value from everything a plugin reports back (log lines, error text, test results, failure reasons): the exact string is replaced by `[redacted]`.

What this does **not** protect, so write plugins accordingly:

- Responses are not scanned for echoed secrets. A service that reflects the key in a body or header hands it to the plugin as plain data.
- A non-ASCII secret cannot be placed in a header value directly (Node sends header values as latin1); use the `b64`/`url` encodings or `auth`.
- A secret used as a header **name** or as a JSON object **key** is not protected: only string values are substituted and redacted.
- Secrets shorter than 4 characters are not redacted by value (they would blank ordinary text).
- A plugin's own error text is shown as written; only secrets are redacted from it, so do not put anything private in an error message.
- The origin allow-list is the boundary for *where* a plugin may fetch. On top of it, the server resolves each request's host once per hop and connects to exactly the address it checked (so DNS rebinding cannot swap it): loopback, link-local, cloud-metadata and reserved addresses (multicast, and the documentation, benchmarking and protocol-assignment ranges) are always refused, and an IPv6 address that carries an IPv4 one (IPv4-mapped, NAT64, 6to4, Teredo) is judged by the IPv4 address; a private (LAN, Docker, Tailscale, ULA) address is allowed only when the configured origin is itself private: a private IP, a single-label name such as `sonarr`, or a LAN suffix (`.lan`, `.local`, `.home.arpa`, `.internal`, `.ts.net`, …). A public name that resolves into the LAN is refused; configure the service by its LAN name or IP instead. Sonarr on the server's own host must be reached by its LAN address, not `localhost`.
- Prefixed-base64 or JSON-pre-serialized secret forms cannot be tokenised: build the value with `auth` or a structured JSON body instead.
- A `secretUrl()` setting (SDK 1.12, see [Secret webhook urls](#secret-webhook-urls-sdk-112)) is a secret whose origin is also a network entry. The host sends it as its origin followed by a token, so the proxy checks that origin first, then puts the real url back in its place: only at the start of the request url, only for that url's own origin, and never with a `.` or `..` path segment after it. A token of it anywhere else (a header, the body, the middle of a url, another encoding) refuses the request. Redirects stay same-origin.

## Triggers

A trigger turns a webhook from another program (Sonarr's and Radarr's import notifications, say) into files to queue. `defineTrigger({ id, title, description, icon, settings, auth, handle })`; Transcoda serves each trigger at `POST /api/triggers/<plugin>/<id>` (`PUT` too):

- **Authentication is core's.** The caller sends a Transcoda API token with the `jobs:create` scope: as the password of Basic auth when `auth` is `{ basic: true }`, in the named header when it is `{ header: 'x-api-key' }`, or always as `Authorization: Bearer`. A browser session is not accepted. `handle` is only called once the token checks out, and it never sees the credentials: `Authorization`, `Proxy-Authorization`, `Cookie` and the declared header are removed from `request.headers` (names in lower case, at most 64, values over 4096 characters dropped).
- `request` is `{ method, headers, body }`, where `body` is the parsed JSON (a body that is not JSON is refused with 400 before the plugin is called). Treat it as untrusted: validate it, and return `ignore` for anything you do not understand.
- `settings`: triggers have no stored settings, and the Plugins page has no form for them, so `handle` always gets the defaults of its `settings` schema. This is deliberate: the triggers so far need nothing of their own, so put what a trigger needs in the integration's settings and read them, and the path mappings, from `ctx.plugin` (`ctx.plugin.paths.toLocal(remotePath)` maps a path the other program reported to Transcoda's).
- Return `{ kind: 'files', files: [{ path, note }] }` (at most 100; `path` absolute, as Transcoda sees it; an optional `dedupKey`, below), `{ kind: 'ignore', reason }` or `{ kind: 'test', message }` (for the other program's test button). Texts are at most 2000 characters. An answer that does not have this shape (a missing field, a wrong type, more than 100 files, a text too long), a thrown error or a call over the 5 s limit is a 502 to the caller, and nothing is queued. A path that has the right shape but cannot be queued (relative, outside every library, not a file) is not an error: that file alone comes back `rejected` with its reason, and the others are queued.
- **`dedupKey`** (optional, at most 2000 characters) names one delivery of a file, so a retry or a second event for the same import is not queued twice; build it from the other program's own ids (Sonarr's episode file id and event type, say). A file whose key this trigger of this plugin already answered less than 5 minutes ago is not queued again: it comes back in the usual 200 answer with `state: 'duplicate'`, `jobId: null` and the reason `delivered with the same dedupKey less than 5 minutes ago`, next to the other files of the call, which are handled as usual. The 5 minutes count from the key's first delivery (a repeat does not extend them). Keys are held in memory only: a restart forgets them, and at most 10,000 are kept, the oldest forgotten first. Without a key, or after the window, a repeat is still not queued twice while a job for the file is queued or running or the file was already processed (the file's `state` says which).
- **Core decides what is queued.** Each file is queued as `jobs.queue` would queue it without a workflow: only an absolute path to a file inside a library, resolved with `realpath` (a symlink that leads out of its library is refused), through the active workflow that feeds that library. A trigger cannot pick a workflow, force a run, make a dry run or name a folder; when the library's workflow has no active version (also one deactivated while the request runs) the file is `rejected` with `no active workflow feeds this library`. The caller gets each file back with its job id and state, or `rejected` and the reason.

## Finish steps and phases

Finish nodes run in phases: `render` (core only: the encode), `gate`, `write` (core only), `library-manager`, `media-server`, `notify`. Plugins use the last three; a plugin finish node declaring `render`, `gate` or `write` is refused. The validator enforces the order along every path (`FINISH_ORDER`): a phase may not come after a later one, and only finish nodes may follow a finish node. A plugin finish node with no outputs ends a path (one with outputs: [Finish steps with outputs](#finish-steps-with-outputs-sdk-16)); several finish nodes on one output (Replace original's, say) run one after the other in phase order; within a phase, left to right on the canvas, then top to bottom. Only finish nodes may share an output (`OUTPUT_MULTIPLE_EDGES`). In particular a workflow that notifies **before** the write is invalid; an existing workflow that did so has an active version that cannot run until the notify node is moved after `core:replace-original` (the editor shows the issue).

`run(ctx, settings)` gets `{ originalPath, newPath, replacedTo, beforeBytes, afterBytes, outcome, containerChanged, problemsSoFar, gate, damage, approval, jobUrl, workflowName, ... }` (`jobUrl` is the job's page, `<TRANSCODA_PUBLIC_URL>/jobs/<id>`, or `null` when that variable is not set; send no link then; `workflowName` is the job's workflow name as the job page shows it) and returns `{ ok: true, message }` or `{ ok: false, message, retryable? }` (either may name an `output`, see below). The file is already replaced when it runs, so a failure never undoes the write:

- `required: false` (a warning): the failure message is recorded as a warning on the job.
- `required: true`: the failure is a **problem** on the job. The job still ends `done`; the Jobs page lists it as "needs attention".
- The plugin being down at that moment is retried once after 10 s; if it is still down the step fails the same way.
- If the server is stopped or the job is canceled during the steps, the remaining ones are skipped with the problem `the server stopped before the remaining finish actions`; the next start does not re-run the write.

(`renameOutputs` on a node migration, which re-keys edges, is read for core nodes only; a plugin's migrations cannot rename ports and the field is ignored.)

A step wired to the **No** (`else`) output of `core:size-gate` runs when the gate failed and nothing was written: `outcome` is `'kept'`, `newPath` equals `originalPath`, `replacedTo` is `null`, `afterBytes` is the size of the discarded result, `containerChanged` is `false`, and `gate` is `{ savedPercent, minSavingPercent }`. On every other path `gate` is `null` and `outcome` is `'replaced'`, `'moved'` or `'copied'`, also when a gate set to write track changes took Yes with a remux (the video copied, `afterBytes` the remux's size). One exception: when the job's only change was writing subtitle files, Replace original leaves the video as it is and writes the files next to it; steps after it get `outcome: 'kept'`, `newPath` equal to `originalPath`, `replacedTo: null` and `afterBytes` equal to `beforeBytes`, while a required step's failure is still a problem, and the `afterReplace` hook does not run. Only the `notify`, `media-server` and `library-manager` phases may follow else; the same failure rules apply, except that a required step's failure is recorded as a warning (the job is `kept_original`, not `done`).

### Finish steps with outputs (SDK 1.6)

A finish node may declare two or more file outputs, so a workflow can go on differently depending on what the step found: a library manager's rescan with **Listed** and **Not listed**, say. `run` names the one the file leaves by in its answer, `{ ok: true, message, output: 'missing' }`; the steps wired to that output run, and the steps behind the others do not. Without `output`, an answer with `ok: true` takes the first output and one with `ok: false` takes none, so nothing behind the step runs (a failure may name an output too). An output the node does not have is a warning on the job and takes none. A finish node's outputs must all be file outputs (`definePlugin` refuses a data output on one).

```ts
defineNode({
  type: 'example:rescan',
  kind: 'finish',
  finishPhase: 'library-manager',
  outputs: [
    { id: 'listed', label: 'Listed', type: 'file' },
    { id: 'missing', label: 'Not listed', type: 'file' },
  ],
  // ...
  async run(ctx, settings) {
    const found = await lookUp(ctx.plugin, ctx.newPath);
    return found
      ? { ok: true, message: `listed as ${found.title}`, output: 'listed' }
      : { ok: true, message: 'not in the library yet', output: 'missing' };
  },
});
```

The step runs after the write, so only later finish steps may follow its outputs, under the same phase rules as any finish step: a library-manager step's outputs take library-manager, media-server and notify steps, a notify step's only notify steps. The editor draws the outputs and its "+" search offers only what fits there. A step that both outputs lead into runs when either is taken; a step beside it on the same output (several finish steps on Replace original's output) runs whatever it answers. The job page shows the output it took, and the steps behind the others as not run. A bypassed node passes the file on its first output. A node with one output (or none) is no branch: `output` is ignored and what follows it runs whatever it answers. Plugins built for an older SDK declare no outputs and work as before.

### The Damaged side (SDK 1.1)

Core's Render node (phase `render`) has a **Done** output and, while its Quality check setting is on, a **Damaged** output; core's Check source node has OK and Damaged outputs. A step below a Damaged output runs when the source file is confirmed damaged (decode errors the source reproduces, or a stream cut off): nothing was rendered or written, and Transcoda never deletes or writes media there; a library manager does any swap. Only `notify`, `media-server` and `library-manager` phases may sit below Damaged (never `gate`, `write` or `render`). There `outcome` is `'damaged'`, `newPath` equals `originalPath`, `afterBytes` equals `beforeBytes`, `replacedTo` is `null`, `containerChanged` is `false`, and `damage` is `{ reason, stream? }` (what is wrong, and the stream when known). On every other path `damage` is `null`. The failure rules are those of else; the job ends `kept_original`, marked as a damaged source, and `onJobDone`/`onJobFailed` do not fire for it.

### Approval's Waiting (SDK 1.5)

Core's Approval node (phase `gate`) holds the verified result until a person approves it (**Approved**, `pass`) or rejects it (**Rejected**, `else`, a side like the size gate's No). Its third output, **Waiting** (`waiting`), takes only `notify` steps: validation refuses any other phase there, and the editor offers none. A step on Waiting runs once the result is parked, and once more a day before the result expires when it waits longer than a day. There `outcome` is `'waiting'`, `newPath` equals `originalPath`, `replacedTo` is `null`, `afterBytes` is the size of the parked result, `beforeBytes` the original's, `containerChanged` says whether the result changes the container, and `approval` is `{ expiresAt, reminder }`: when the result is rejected for want of an answer (ISO 8601, UTC) and `true` on the reminder, `false` on the first run. On every other path `approval` is `null`. `jobUrl` opens the job page, where a person approves or rejects it; send it when it is not `null`. Nothing is written yet, so a failure, a required step's too, is a warning on the job, which keeps waiting (a required step that fails with `retryable` is tried once more after 10 s, as after the write). The job may be answered while the step runs: the answer waits for it to end.

A finish node may declare `damagedOnly: true`: validation then refuses it anywhere but below a Damaged output, and the editor only connects it there. `damagedOnly` on any other kind of node is an error in `nodeMetadata`.

An output port may declare `shownWhen: { setting, equals }`: the port exists only while the node's setting deep-equals `equals` (Render's Damaged port uses `{ setting: 'qualityCheck', equals: true }`). A hidden port takes no edges: validation reports an edge from one and the engine never follows it.

Hook payloads (`HookJob`) carry the same `jobUrl` (`string | null`) and `workflowName` (`string`).

Hooks are best effort and never change a job: `afterReplace` runs after the write and before the plugin steps (not when the job only wrote subtitle files and kept the video: nothing was replaced); `onJobDone` and `onJobFailed` run after the result is stored and do not hold a worker lane. Hooks are skipped on shutdown and are not replayed on the next start.

## Data nodes with several outputs

A data node with one `data:*` output returns that port's value as `value`. With several outputs, `value` must be an object whose keys are the output ids, for example `{ language, title, ids }`: each port gets `value[id]`. A missing key gives `'unknown'` on that port; a `value` that is not an object gives `'unknown'` on every port, and the trace reason gets the suffix ` (expected an object keyed by output id)`.

## What a build hook may change

A plugin build hook may change the model's `container`, `targets` and `streams` (within the limits below). Every other field must come back as the hook got it. In particular a plugin cannot change ffmpeg's global or input options (`globalArgs`, `inputArgs`): those act on the whole ffmpeg run, not just on the output file, so only core nodes set them. The walk fails a node that changes them with `plugin build hooks cannot change ffmpeg's global or input options`, and one that changes or adds any other field with `plugin build hooks can change only the container, the targets and the streams`. Either way nothing is rendered and the original stays as it is.

## Extra input files in the build model

`BuildModel.extraInputs` lists files ffmpeg reads besides the source (today: subtitle sidecars that core's `core:embed-sidecar-subtitles` found next to the video). A `StreamPlan` with `input ≥ 1` comes from `extraInputs[input - 1]`; its `sourceIndex` is `-input`. A plugin build hook may read both (to look at what was added, or to change such a stream's language or flags), but must not add, remove or change an extra input, or add or re-point a stream's `input`: the walk fails the node with `plugin build hooks cannot change input files` and renders nothing. Both fields are optional, so plugins built against an earlier 1.x SDK stay compatible.

## Loudness targets in the build model

Since SDK 1.6.0, `StreamPlan.loudness` (`{ integrated, truePeak, range }`: LUFS, dBTP, LU) marks a converted audio stream that core's `core:encode-audio` normalizes in two passes: the engine measures the source track first, then encodes with what it measured. A plugin build hook may read it (to see that a track is a normalized copy) or drop such a stream, but must not set it on a stream or change it: the walk fails the node with `plugin build hooks cannot change loudness normalization`. The field is optional, so plugins built against an earlier 1.x SDK stay compatible.

## Subtitle files to write in the build model

Since SDK 1.6.0, `BuildModel.sidecarOutputs` lists subtitle tracks of the source that core's `core:extract-subtitles` writes as files next to the video (`Example Show S01E03.en.forced.srt`): each names the source stream (`sourceIndex`), the file's name (`file`), how ffmpeg writes it (`codec`, `format`), what to do with a file already there (`ifExists`) and a `label` for the plan. A plugin build hook may read the list, but must not add, remove or change an entry: the walk fails the node with `plugin build hooks cannot change subtitle files to write`. A hook may still drop a subtitle stream; the file is extracted from the source either way. The field is optional, so plugins built against an earlier 1.x SDK stay compatible.

## Testing helpers (`@transcoda/sdk/testing`)

- `fakePluginContext({ settings, responses, mappings, dryRun })`: a `ctx.plugin` whose `fetch` answers from a script (`match: { url: string | RegExp, method? }`, consumed in order); an unscripted call throws a `failed`-kind error. Its fetch errors are plain `Error`s with `name` and `kind`, not instances of the SDK classes, exactly as a bundle sees the host's, so `instanceof` misuse fails in your tests. It records `calls` and `logs`.
- `fakeHookContext(partial?)`: a complete `DecideContext`, clock (`now`) included, so a plugin test does not patch it: one hevc video and one aac `eng` audio stream, file `/media/a.mkv`. It also serves as the base for build, finish, data and run contexts.
- `runDecide`, `runBuild`, `runFinish`, `runData`, `runFinishRun(node, ctx, settings)`: parse `settings` with the node's schema (throwing on failure) and call the hook. `runTrigger(trigger, ctx, request, settings)`, `runTest(integration, ctx)`.

Run a plugin's tests with Vitest as usual; nothing needs a network, ffmpeg or Transcoda.

## Starting a plugin (`create`, SDK 1.8)

```sh
npx @transcoda/sdk create tidy-names --template notify
```

writes a new plugin project into `./tidy-names` (or `--dir <folder>`; the folder must be empty). The name is the plugin's name: lowercase letters, digits and dashes, starting with a letter, not `catalog` or `catalogs`; every node type starts with it. Templates:

- `notify` (the default): an integration with a webhook URL and an optional token, and a finish step in the `notify` phase that posts the job to it.
- `media-server`: an integration with a server URL, an API key and path mappings, and a finish step in the `media-server` phase that asks the server to rescan the new file's folder (as the server sees it, through `ctx.plugin.paths`).
- `condition`: a condition node (Yes and No) that branches on the file's size.

Each project has `src/` with a test beside every node (`@transcoda/sdk/testing`), a `tsdown.config.ts` that builds one self-contained `dist/<name>-<version>.js`, a `tsconfig.json`, `npm run dev` (rebuild on every save), a `README.md`, an `AGENTS.md` with this guide's rules for coding agents, and `.github/workflows/release.yml`: on a `v<version>` tag it checks the tag against `package.json`, type-checks, tests, builds and attaches the bundle and its `.sha256` to a GitHub release. The tool versions are the ones this SDK is built with.

## Declarative plugins (SDK 1.11)

Most integrations are "call this endpoint with these settings": rescan a library, post a notice, call a webhook. Such a plugin can be a **manifest instead of code**: one JSON document that names the settings, a test request for **Check connection**, and each finish step's request and how its answer is read. Transcoda's host runs it with a generic runner built into the SDK, so the plugin runs no code of its own, and what it sends where can be read in the document. The worked example is [`examples/plugins/larchlight.plugin.json`](../examples/plugins/larchlight.plugin.json) (Larchlight is an invented library manager).

```json
{
  "transcoda": "declarative/1",
  "name": "larchlight",
  "version": "1.0.0",
  "sdk": "^1.11",
  "integration": {
    "title": "Larchlight",
    "settings": {
      "url": { "type": "url", "description": "Larchlight URL, for example http://larchlight:7070" },
      "apiKey": { "type": "secret", "description": "API key" }
    },
    "test": {
      "request": { "method": "GET", "url": "{settings.url}/api/v1/system/status", "headers": { "X-Api-Key": "{settings.apiKey}" } },
      "message": "Connected to Larchlight {response.version}",
      "version": "version"
    }
  },
  "nodes": [
    {
      "id": "rescan", "title": "Rescan in Larchlight", "description": "Asks Larchlight to rescan the folder.",
      "icon": "refresh", "phase": "library-manager",
      "request": {
        "method": "POST", "url": "{settings.url}/api/v1/rescan",
        "headers": { "X-Api-Key": "{settings.apiKey}" },
        "json": { "folder": "{file.remoteFolder}", "file": "{file.name}" }
      },
      "message": "Larchlight rescanned {file.name}",
      "outputs": [{ "id": "listed", "label": "Listed" }, { "id": "missing", "label": "Not listed" }],
      "output": { "field": "matched", "cases": { "true": "listed" }, "otherwise": "missing" }
    }
  ]
}
```

**The document.** `transcoda` is `"declarative/1"`. `name`, `version` and `sdk` are those of any plugin (declarative plugins need a core with SDK 1.11 or later, so `sdk` is `"^1.11"`); `icon` is optional, as for code plugins. Every object is strict: a key the format does not know is an error, so a typo never passes silently.

- **`integration`**: `title`, an optional `id` (default: the plugin's name), `settings`, `test` and an optional `discovery` (as in [Finding the service on the network](#finding-the-service-on-the-network-sdk-17)). A setting is `{ "type", "description", "optional"?, "advanced"?, "default"? }`; `description` is what `.describe()` is to a code plugin (the label, then a hint after the first comma). Types: `string` (`maxLength`), `number` (`min`, `max`, `integer`), `boolean`, `enum` (`values`), `url`, `secret`, `secretUrl` (SDK 1.12, see [Secret webhook urls](#secret-webhook-urls-sdk-112)) and `pathMappings`. Secrets are stored encrypted, shown and handled exactly like a code plugin's `secret()` fields (see [Secrets and `fetch`](#secrets-and-fetch)).
- **`nodes`**: finish steps (at most 32). Each has an `id` (the node type is `<name>:<id>`), `version` (default 1), `title`, `description`, `icon`, `phase` (`library-manager`, `media-server` or `notify`), `required` (default false: a failure is a warning; true: a problem), its own `settings` (`string`, `number`, `boolean` and `enum` only: secrets, urls and mappings belong to the integration), `migrations`, `request`, an optional `message`, and optional `outputs` with `output`.
- **`request`**: `method` (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`), `url`, `query` (name to template), `headers` (name to template), `auth` (`{ "bearer" }`, `{ "basic": { "username", "password" } }`, `{ "header": { "name", "value" } }` or `{ "query": { "name", "value" } }`, applied by the server like a code plugin's `auth`), a body as `json` (any JSON) or `text`, `timeoutMs` (1 to 60 s) and `success` (the statuses that count as success; default any 2xx).

**Templates are placeholders only.** A placeholder is `{scope.name}`, and nothing else may stand between braces: no operators, filters, defaults, calls or nesting, and a `{` or `}` that is not part of a placeholder makes the document invalid. There is no expression language and there never will be; anything conditional or stateful stays a code plugin. Scopes:

| Placeholder | Value |
| --- | --- |
| `{settings.<field>}` | an integration setting |
| `{node.<field>}` | one of this step's own settings |
| `{file.path}`, `{file.name}`, `{file.folder}` | the file after the write, its name and its folder |
| `{file.remotePath}`, `{file.remoteFolder}` | the same through the integration's path mappings, as the service sees it |
| `{file.originalPath}`, `{file.beforeBytes}`, `{file.afterBytes}` | the original path and the sizes |
| `{job.id}`, `{job.url}`, `{job.workflow}`, `{job.outcome}`, `{job.problems}` | the job (`url` is empty without `TRANSCODA_PUBLIC_URL`; `problems` is a list) |
| `{response.<field>}` | in a `message` only: a field of the JSON answer, as a dotted path (`data.items.0.title`) |

The test request may name only `{settings.…}`, and its `message` `{response.…}` too. A placeholder that names a setting the document does not declare is an error when the plugin loads.

**Values are always data.** Each value is put in once and never read as a template again, so a file called `{settings.apiKey}.mkv` is sent as exactly that name. Where it goes decides the encoding:

- `url` must start with a `url` integration setting (`{settings.url}`), followed by `/` or `?`. That setting is put in as the address it is (without trailing slashes); every later placeholder is percent-encoded as one piece (`/`, `?`, `#` and `&` included), so a file name can never add a path segment or a query. A value that would make a `.` or `..` segment fails the step before anything is sent.
- `query` values are form-encoded; a parameter whose value is empty is left out.
- `json`: object keys are literal. A string that is exactly one placeholder takes the value with its type (`"{file.afterBytes}"` is a number, `"{job.problems}"` a list, a missing value `null`); any other string is text. The body is serialized as JSON, so a value can never end a string or add a field.
- `text` is sent as it is rendered, with `content-type: text/plain; charset=utf-8` unless a header sets one.
- A header whose value is empty is left out; one whose value would hold a line break fails the step. An `auth` that names a value that is not set (an optional secret left empty) is left out.

**Secrets** (`{settings.<secret field>}`) may stand in `auth`, header values, query values and the body, and nowhere else: a document that puts one in the url or a message does not load. They reach the request the way a code plugin's do, as tokens the server's fetch proxy replaces after its origin check, and they are never logged.

**The network.** The plugin may connect only to the url settings its requests start with: those are its `allowedOrigins`, and so its `network` list, shown before install. There are no fixed origins in a declarative plugin: every host comes from the settings.

#### Secret webhook urls (SDK 1.12)

Some services put the credential in the url itself: a chat webhook such as `https://chirpline.example/api/hooks/4417/<token>` needs no other key. Such a url is a `secretUrl` setting. The worked example is [`examples/plugins/chirpline.plugin.json`](../examples/plugins/chirpline.plugin.json) (Chirpline is an invented chat service):

```json
"settings": {
  "webhook": { "type": "secretUrl", "description": "Webhook URL, from the channel's Integrations page in Chirpline" }
},
"request": {
  "method": "POST",
  "url": "{settings.webhook}?wait=true",
  "query": { "thread_id": "{node.thread}" },
  "json": { "content": "{file.name} is done ({job.outcome}) in {job.workflow}" }
}
```

- It is a secret: stored encrypted, shown only as set (never its last characters), redacted from everything the plugin reports (by its whole value and by every piece after its address that could hold the credential: the path, the query, each path segment, the last segments together, each query pair and value, from 4 characters on; a shorter piece such as `api` stays readable), and sent to the fetch proxy only as a token.
- It is a network entry by its **origin** only: `{settings.webhook}` starting a request url puts it in `allowedOrigins`, the install dialog lists it as "The Webhook URL you enter in its settings", and the proxy allows that url's scheme, host and port.
- It may only **start** a request url, and only a query may follow it (`{settings.webhook}`, `{settings.webhook}?wait=true`, plus `query`): no path, so nothing can climb out of the secret path. The query is joined to the url's own query with `&`. It may not stand anywhere else: not in a header, the body, `auth`, a query value, a message, or later in a url.
- The value must be an `http://` or `https://` url with a path or a query, without a user name, password or `#fragment`.

A code plugin gets the same with `secretUrl()` from `@transcoda/sdk` and `allowedOrigins: ['$settings.webhook']`. Build the request url from `ctx.settings.webhook` exactly as it is (Transcoda hands it over normalized, as `new URL(value).href` writes it) and add only to its end; the proxy refuses a request where the url appears in any other form or place.

**The answer.** The answer is read only when a `message` names `{response.…}` or the step has `output` (otherwise nothing of it is kept). A JSON answer is read as JSON; anything else counts as an answer without fields. A status outside `success` fails the step with `<title> answered HTTP <status>`, retryable for 5xx and 429; a request that cannot be sent (refused, timed out, unreachable) fails with its reason and is retryable. Check connection reports 401 and 403 as unauthorized and a failed request as unreachable; `test.version` names the field that holds the service's version.

**Outputs.** A step with `outputs` (2 to 8, each `{ "id", "label" }`) needs `output`: `field` is a dotted path into the answer, `cases` maps the field's value as text (`"true"`, `"done"`, `"3"`) to an output id, and `otherwise` (default: the first output) is taken when no case matches or the field is missing. A failed request takes no output, as for a code plugin's `ok: false`. See [Finish steps with outputs](#finish-steps-with-outputs-sdk-16).

**Versions and migrations.** A step's `version` and `migrations` work as in [Node versions and migrations](#node-versions-and-migrations): each step is `{ "from", "to", "risk", "note" }` plus data operations applied in this order: `rename` (`{ "old": "new" }`), `remove` (a list of keys) and `set` (`{ "key": value }`).

**Distribution and trust are unchanged.** A declarative plugin is released, signed, listed in a catalog, checksummed, blocklisted, attested and installed exactly like a bundle: the document is the bundle (its catalog entry's `url` points at the `.json`; Transcoda stores it under the bundle's usual name). The manifest beside it is `pluginManifest(declarativePlugin(document))`. It runs in its own sandboxed host with the same limits; the host recognizes it because its first character that is not white space is `{`, reads it as data and never imports it. It sends secrets to hosts, so trust in its source still matters.

**"No plugin code" (SDK 1.12).** The Plugins page and the install dialog say "No plugin code: requests only" for a declarative plugin, and only when every step agrees:
- its manifest says `"declarative": true` (`pluginManifest` of a `declarativePlugin`; a code plugin's never does, even one that exports a `declarativePlugin(…)`);
- its catalog entry says `"declarative": true` too. The installer refuses a manifest and an entry that disagree. An entry without the key (an older catalog builder) installs the plugin without the claim;
- its bytes are a valid document. The installer and every start refuse a claim over JavaScript ("the manifest says the plugin is declarative, but its bundle is JavaScript");
- the host read it as a document. A host that loaded JavaScript does not start.

A declarative plugin built with SDK 1.11 still installs and runs, without the claim.

**Testing.** `declarativePlugin(document)` from `@transcoda/sdk` returns the plugin the host would run (or throws a `TypeError` naming what is wrong), so the [testing helpers](#testing-helpers-transcodasdktesting) work on it: `runTest(plugin.integration, fakePluginContext(…))`, `runFinishRun(plugin.nodes[0], ctx, settings)`. In [developer mode](#developer-mode) a `*.plugin.json` in the folder loads and reloads like a bundle.

## Developer mode

Developer mode runs the bundles you build without a catalog, a checksum or a signature, and reloads one when it changes:

1. Start Transcoda with `TRANSCODA_PLUGIN_DEV_DIR` set to an absolute folder. Transcoda loads every `*.js` and `*.plugin.json` in it, and one folder down every `*/dist/*.js` and `*/*.plugin.json`, so the folder can hold bundles, [declarative plugins](#declarative-plugins-sdk-111) or plugin projects (a `create` project builds into `dist/`). In Docker, mount the folder read-only and set the variable to its path inside the container.
2. Turn on **Developer mode** in Settings → Plugins. It is **off by default** and is changed only there, in a signed-in browser session: the API refuses every API token for a settings change, and no MCP tool reaches it. Without the variable the switch cannot be turned on.
3. Run `npm run dev`. Transcoda looks at the folder every second; a bundle that changed and has stayed the same for one look is started again (its settings and its enabled or disabled state are kept), a new one is loaded, a deleted one is unloaded.

A development plugin is marked **Development** on the Plugins page (and `DEVELOPMENT (unsigned)` in MCP's `list_plugins`), and every page shows a banner while the mode is on, also in production builds. It runs in exactly the sandbox of an installed plugin: its own process under Node's permission model, its own plugin user in the Docker image, a staged copy of the bytes Transcoda read (never the file in your folder), the controlled HTTP client, the same limits. Before it runs, Transcoda starts the bundle once in a throw-away host, also as a plugin user, to read its manifest. What it skips is the catalog, the checksum, the signature and the blocklist; it is never written to the database, and its settings and enabled state live in memory until Transcoda restarts or the mode is turned off.

**A development plugin never replaces an installed one.** A bundle whose plugin name is already installed (from a catalog), or already loaded from another file in the folder, is not loaded: the Plugins page lists it under "A development bundle was not loaded" with the reason, and the log says the same. Remove the installed plugin (the bundle then loads at the next look) or give the development plugin another name. Installing a plugin from a catalog while a development plugin of that name is loaded is refused as `already installed`. A bundle that does not start, or whose `sdk` range this core does not satisfy, is listed the same way. A development plugin is removed by deleting its bundle or by turning the mode off, not from the Plugins page.

`TRANSCODA_DEV_PLUGINS=/abs/a.js,/abs/b.js`, the older way, is for working on Transcoda itself (the tests use it): it loads bundles from arbitrary absolute paths at start, with no reload. Such a plugin runs under Node's permission model with the same limits (its read grant is for that file, resolved through symlinks), but it is **not isolated**: it runs as the server's user from its own path, is not staged, and its checksum and signature are never checked. With the server's user it can signal the server. It is listed as Development too, never persisted, and its enabled state and settings live in memory for the life of the process. A dev bundle with the name of an installed plugin, a second bundle of one name, or a bundle that does not start is refused and logged as an error. `TRANSCODA_PLUGIN_INSPECT=1` starts the hosts with `--allow-inspector --inspect`. Both variables stop the server when `NODE_ENV=production`; `TRANSCODA_PLUGIN_DEV_DIR` does not.

Outside production the logger prints each line's message followed by its structured fields as `key=value` pairs (a plugin's name, a finish step's text, the job id); production writes the same fields as JSON lines.

## `--check-plugin`

```sh
node apps/server/dist/main.js --check-plugin path/to/bundle.js
# {"ok":true,"name":"example","version":"1.0.0","sdk":"^1","compatible":true,"nodes":[...],"integration":null,"triggers":[],"hooks":[],"network":[]}
```

Starts the bundle once in a sandboxed host with empty settings, prints one JSON line and exits 0 (`ok: true`) or 1. It touches no database, config directory or ffmpeg. The plugins repo's `scripts/host-check.mjs` runs it over every built bundle; it fails when a bundle does not start or its `sdk` range is not satisfied by this core. `--expect-denials --other-bundle <file>` is the image's sandbox check (see below).

## Releasing from the plugins repository

Each plugin is versioned on its own (`plugins/<name>/package.json`, `"transcoda": { "sdk": "^1" }`, no runtime `dependencies`; everything is inlined by tsdown). To release: bump `version`, merge to `main`, tag the merge `<name>-v<version>` (for example `sonarr-v1.2.0`) and push the tag. The release workflow checks the tag against the manifest, runs the checks, builds `<name>-<version>.js` and its `.sha256`, signs the bundle (`<name>-<version>.js.sig`, see below), and attaches them to a GitHub release (a `-beta.1` suffix marks a pre-release). The official catalog (`index.json` on the repository's `catalog` branch) is built from those releases: per version the bundle, manifest and signature URLs, `sha256`, `size`, the SDK range, the core versions it was tested against and, when the release recorded service tests, the service builds they passed on (`testedWith`, written into the manifest too). Transcoda checks the checksum and the signature before it runs a single line of the bundle, and refuses a bundle whose manifest disagrees with the catalog. The index's `latest` hint is authoritative: when it names a listed, compatible version it wins over the newest compatible one for update checks, so the index generator must keep `latest` pointing at the newest stable release or installed plugins will not be offered the update.

To try the whole path on one machine, `examples/plugins/local-catalog.json` is an index for the built example plugin. Entry urls must be `http(s)`: serve the plugin's `dist` folder over plain HTTP (use a real HTTP/1.1 server with `Content-Length`; see `docs/archive/m3-gate.md` for a note on `python3 -m http.server`) and start the server with `TRANSCODA_PLUGIN_CATALOG_URL=file:///…/examples/plugins/local-catalog.json` and `TRANSCODA_PLUGIN_CATALOG_KEY=none` (a `file:` or `http:` catalog is accepted outside production only). The example index is **unsigned**, and the official slot verifies signatures with the pinned keys, so without `TRANSCODA_PLUGIN_CATALOG_KEY=none` the catalog is refused with `catalog signature missing`; `none` is refused when `NODE_ENV=production`. It also makes the blocklist (below) be read unsigned. Regenerate the `sha256` and `size` in the file when you rebuild the bundle.

## What the sandbox does and does not do

> Plugins are code that runs inside Transcoda. Treat installing one like installing software on the server. Each plugin runs in its own process under Node's permission model: it can read only its own bundle, cannot write files, start programs, load native code or read other plugins' settings, and it never touches your media or the database — Transcoda does all file work and gives plugins data only. Its memory and the time each call may take are limited, and a plugin that crashes is restarted and, if it keeps crashing, stopped, with its nodes marked in the editor.
>
> This is accident protection, not a wall. A plugin reaches the network only through Transcoda's controlled HTTP client, which connects only to the servers its settings allow: Node's permission model refuses sockets and DNS lookups of its own, so only a flaw in that model would get past it. A malicious plugin could still exhaust memory the heap limit does not count. In the Docker image every plugin process runs as an unprivileged user of its own, so it cannot signal Transcoda's own process or another plugin's, or read `/config` (with `PLUGIN_UID_COUNT=1` all plugins share one user and can signal each other); outside the image, when the container is started with `--user`, or with `TRANSCODA_PLUGIN_ISOLATION=off`, plugins share Transcoda's user and can do all three. The official catalog only lists builds made by our CI from the public source, signed with a key this version of Transcoda knows; the signature and checksum are verified before every start, and a blocklist we publish stops known-bad builds within an hour. Custom catalogs are unsigned unless you pin their key, and show a warning for this reason. Install only what you would run on the server yourself.

How it is enforced, so you can check it: the host is forked with `--permission` (and never `--allow-net`), `--allow-fs-read` for the host file and the plugin's bundle only (both grants are dropped with `process.permission.drop` after the import, using the functions as they were before the bundle loaded, and the host stops if a grant is still in force afterwards), `--disallow-code-generation-from-strings`, `--max-old-space-size`, an environment of just `PATH` and `NODE_ENV`, and no stdin. `apps/server/src/plugins/runtime/sandbox-expectations.test.ts` runs 28 probes (reading another file, writing, spawning, loading an addon, reading the environment, opening a TCP, TLS, UDP or Unix socket, listening, making an HTTP request without `ctx.fetch`, resolving a name, signalling the server or another plugin's process, which user the host is, and so on) inside a real host and compares every answer with `sandbox-expectations.ts`; the image CI runs the same check against the built image (`--check-plugin … --expect-denials`, exit 0 when every probe is denied as expected, and the result must report uid `65001` for the checked host and `65002` for a second host started beside it, no capabilities, `NoNewPrivs 1`, niceness 10 and `oom_score_adj` 1000). A new Node release that changes an answer fails the suite instead of weakening the promise unnoticed.

**The plugin user.** In the Docker image the entrypoint starts as root only to prepare ids and directories, then runs the server as `PUID:PGID`. It exports `TRANSCODA_PLUGIN_UID`, `TRANSCODA_PLUGIN_UID_COUNT` and `TRANSCODA_PLUGIN_GID` (from `PLUGIN_UID`, `PLUGIN_UID_COUNT` and `PLUGIN_GID`, default `65001`, `256` and `65001`; the uid range never holds the server's uid or 0, the gid is never the server's or 0) and the staging directory. Each running host gets the lowest free uid of the range (`65001`–`65256` by default) and gives it back when it exits and no process is left under it (a uid that still has one stays unused until Transcoda restarts, with a warning in the log), so no plugin can signal another; a plugin that would start while every uid is taken stays `stopped: no free plugin user id: …`. The server starts every host through `setpriv --reuid --regid --clear-groups --inh-caps=-all --ambient-caps=-all --no-new-privs`, so a host has no permitted, effective, inheritable or ambient capability and `NoNewPrivs 1`, then, as the plugin user, through `nice -n10` and `choom -n1000`: a host that spins yields the CPU to Transcoda and ffmpeg, and is the kernel's first choice when the container runs out of memory. Neither can be undone by the plugin user. (The host's bounding set stays at the server's; dropping it needs `CAP_SETPCAP`, which the server deliberately lacks, and with an empty permitted set and no-new-privs it cannot be used.) After the host reports ready, the server reads `/proc/<pid>/status` and stops the plugin with `plugin host is not isolated: <field> expected <x>, got <y>` if the uid, gid, capabilities, `NoNewPrivs`, niceness (at least 10) or OOM score (1000) are not what was asked for; this check runs after the host has evaluated the bundle's module code, so it proves what runs from then on, not what the first lines of the bundle could do. The bundle a host runs is a copy staged in `/run/transcoda/plugins` (a tmpfs the plugin group can read: mode `0640` files in a `2710` directory): `/config` has no access for others, and making `/config/plugins` group-readable would also expose every `0644` file under `/config`. The copy is written from the bytes that were just verified, so what runs is what was checked; if the staging directory is missing or not writable the plugin is `stopped: cannot stage bundle: <reason>` (no restart loop, other plugins unaffected). Dev plugins from `TRANSCODA_DEV_PLUGINS` are **not isolated**: they run from their own path as the server's user (and are refused in production anyway). Developer mode's plugins (`TRANSCODA_PLUGIN_DEV_DIR`) are: they are staged and run as a plugin user like any other. On Linux in production the server refuses to start without isolation (a container started with `--user`, or a staging directory that cannot be prepared) unless `TRANSCODA_PLUGIN_ISOLATION=off` says that is intended; with it off, plugins run as the server's user as the promise says.

**What the server itself is granted.** The server process keeps exactly three capabilities, nothing else (bounding, inheritable, ambient and effective set `00000000000000e0`, plus no-new-privileges): `CAP_SETUID` and `CAP_SETGID` to start each host as the plugin user, and `CAP_KILL` because signalling another user's process needs it (the supervisor kills a spinning host and its process group). The root entrypoint also needs `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `FSETID` and `SETPCAP`, which it drops before the server starts; `docker/docker-compose.yml` lists them with `cap_drop: [ALL]`, `no-new-privileges`, a read-only root filesystem and `pids_limit`, and the `hardening` job of the image CI checks the shipped compose file (the server's capability sets, a host that cannot signal the server, `/config` unreadable for the plugin user). ffmpeg and ffprobe, which the server starts, are also started through `setpriv` with their capabilities dropped. Never mount `docker.sock` or run the container privileged.

**Signatures.** Every official bundle, the catalog index and the blocklist are signed by one ed25519 key held in the plugins repository's CI. The signature is a detached file `<url>.sig` beside the document: `{ "schema": 1, "alg": "ed25519", "keyId": "<id>", "signature": "<base64 of the 64-byte signature over the exact bytes of the file>" }`. The signature covers the bytes, not the checksum: Transcoda verifies the downloaded bundle before it writes it, stores `<name>-<version>.js.sig` beside it, and verifies the checksum and the signature again before **every** start; a signed plugin whose `.sig` is gone is `bundle signature missing; reinstall` (never started on the checksum alone), a changed one `bundle signature invalid; reinstall`, and a bundle whose key is no longer known `signed with an unknown key <id>; update the plugin`. A catalog whose `.sig` answers 404 is `catalog signature missing`, never "unsigned, carry on". The public keys are pinned in `apps/server/src/platform/official-plugins.ts` (`OFFICIAL_SIGNING_KEYS`): key `2026-10`, pinned since 2026-10-18. (A production build whose list were empty would refuse the official catalog and log one warning at start.) `TRANSCODA_PLUGIN_CATALOG_KEY` replaces the pinned list with `<id>:<64 hex>` keys (or `none`, outside production only; see `env.md`). Rotating the key: add the new public key to `official-plugins.ts` and release core, switch the CI secret, and remove the old key two core releases later (a bundle signed with a removed key then stops at its next start, with the message above). If the key is compromised, in this order: generate a new key, pin it and drop the compromised one in a core release, re-sign the index and the blocklist with the new key, then add the sha256 entries for the affected builds. A server on an older core has no protection until it updates. A custom catalog is unsigned unless the admin enters its key (`<keyId>:<64 hex>`, comma-separated for several) when adding it; its index and bundles must then be signed with a key of that id, and removing such a catalog makes its plugins stop at their next start with `signed with an unknown key <id>`. A plugin recorded as installed without a signature (from an unsigned catalog, or with `none`) is never signature-checked later, even after a key is pinned: reinstall it from a signed catalog. Signed documents carry a `generated` time but no expiry. A signed index older than the last verified one in the cache (`<plugins dir>/.catalog/`) is refused (`catalog index older than the cached one`, logged as a warning) and the cached one stays in use; the blocklist likewise never goes back to an older list. What is not covered: a server with no cache yet (a new install, or a catalog added since) takes any validly signed index, and whoever controls the network path can keep replaying the newest index the server has seen, or block the fetch, so an update is hidden until the path is clean again. Neither can make Transcoda run an unsigned build, and the blocklist is the answer to a known-bad one.

**The blocklist.** `blocklist.json` and its `.sig` sit beside `index.json` on the plugins repository's `catalog` branch (`TRANSCODA_PLUGIN_BLOCKLIST_URL`), signed with the same key. An entry names a build by `sha256`, or by `name` with an optional `versions` range, plus a `reason` and an optional advisory `url`. An entry that has both `sha256` and `name` matches either one (OR): the hash alone is enough to block that build, and the name (within the range) alone is enough to block any build of that name. It is fetched at start, hourly and when the catalog is refreshed, cached on disk, and read at start from the cache without the network. It **fails open on a fetch error and fails closed on a positive match**: a list that cannot be fetched or verified blocks nothing new and the last good list stays in force, one entry that does not parse makes the whole document invalid (the previous list stays), and an older signed list never replaces a newer one (`generated` only moves forward). A match is checked at install and update and before every start; an installed plugin it names is stopped with `blocklisted: <reason>` within the hour. The card shows `Blocklisted: <reason>` (with an advisory link), a catalog entry shows `blocklisted: <reason>` and cannot be installed, `list_plugins` appends `BLOCKLISTED: <reason>`, and the catalog view reports when the list was last checked or why it is unavailable. Development plugins are never blocklisted. When `TRANSCODA_PLUGIN_CATALOG_KEY` sets keys other than exactly the pinned ones, the official blocklist cannot verify and blocks nothing; the server logs a warning at start saying so.

**Known limits, not fixable in-process.**

- `--disallow-code-generation-from-strings` is **not a boundary**. `vm.runInNewContext`, `vm.compileFunction` and similar run strings regardless of it. They gain no privilege (the permission model and the plugin user still apply), but do not rely on the flag.
- The fetch proxy filters addresses, but only for requests that go through it. It reaches only the integration's allowed origins (from the admin's settings), resolves each hop's host once and connects to exactly the address it checked (`apps/server/src/plugins/network/address-policy.ts`): loopback, link-local, cloud metadata (`169.254.169.254`, `100.100.100.200`, `fd00:ec2::254`) and reserved or multicast addresses are always refused, and a private address (RFC 1918, `100.64.0.0/10`, IPv6 ULA) only when the allowed origin's host is itself private (a private IP, a single-label name such as a Docker service, or a LAN suffix such as `.lan`, `.local`, `.home.arpa`, `.ts.net`). A public name that resolves into the LAN is refused. The proxy is a plugin's only way onto the network: the host runs without `--allow-net`, so Node's permission model refuses its own sockets (TCP, TLS, UDP, Unix sockets, listening) and DNS lookups, and the denial probes above check each of them. What remains is a flaw in the permission model itself; a network namespace per plugin, which means running plugins in a separate container, would cover that too. Never mount `docker.sock`.
- Plugin hosts have a uid each but share one gid: the staged bundles are readable for the plugin group, so only Node's permission model keeps a plugin from reading another plugin's bundle through the filesystem (its read grant names its own bundle only), and bundles are public code. With `PLUGIN_UID_COUNT=1` all hosts share one uid too, and a plugin can signal another plugin's host.
- Memory outside the V8 heap (buffers, native memory) is caught only by the RSS poll once a second and by the container's memory limit (`mem_limit` in compose). If a fast allocation reaches that limit first, the kernel stops a plugin host before Transcoda or an ffmpeg (their OOM score is the highest).
- CPU: a call that runs too long is stopped by its timeout, but code a plugin runs outside a call (a timer) can keep one core busy. It does so at niceness 10, behind Transcoda and ffmpeg; there is no per-plugin CPU quota. A `cpus:` limit on the container caps everything together.
- `ctx.plugin.fetch` buffers each response in Transcoda's memory, up to 16 MB, for 2 requests at a time per plugin. All plugins' buffered responses together stay within one server-wide budget, 64 MB by default (`TRANSCODA_PLUGIN_FETCH_BUDGET_MB`). A response that does not fit waits in line for room, first come first served, for at most 10 seconds (or the request's own timeout), then fails with `FetchFailed` (`kind: 'failed'`) and a message that names the budget. Small JSON answers never notice it. Responses are not streamed to the plugin, so a plugin that needs large bodies should fetch them one at a time; size `mem_limit` with the budget in mind if you raise it.
- Transcoda verifies the build attestation of every official bundle before it installs or updates it: the bundle must be attested by the plugins repository's release workflow. A bundle from a custom catalog is not checked.

Install, update, remove, enable, disable, settings and catalogs are admin-session actions only: no API token scope and no MCP tool reaches them (`plugins.list` is readable with the `read` scope and never includes settings).
