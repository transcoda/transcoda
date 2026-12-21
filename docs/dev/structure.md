# Structure

Where code goes in `apps/server/src`, `apps/web/src` and `packages/`, and how `pnpm check-structure` holds it there. Read this first when you add a file or a folder. Code style is in [conventions.md](conventions.md), test tiers in [testing.md](testing.md).

The tree below is the layout as it is. The few things that broke a rule before the check existed, and are not fixed yet, are listed in `scripts/structure-allowlist.json`, a list that only shrinks.

## Three rules

**Rule A: layers.** Each folder directly under `src/` is an area, and so is each folder directly under the server's `engine/`. Areas are layered in a fixed order. A production file imports from its own layer and from layers below it, never from a layer above. Tests and test support may import anything.

**Rule B: a file that grows becomes a folder.** When `x.ts` nears 600 lines, or you are about to add a second file named after it (`x-…`) next to it, make a module folder instead:

```
verify/
  verify.ts               the entry: named after the folder, the only file code outside imports
  verify.test.ts
  verify.targets.test.ts  a further test file on the same subject takes a dot part
  durations.ts            internal, named for what it holds (no "verify-" prefix)
  durations.test.ts
  testing.ts              fixtures and builders for this folder's tests (optional)
```

- A folder holding a file with its own name is a module folder. Code outside it imports only the entry; files inside it, tests included, import anything in it. Tests outside may also import its `testing.ts` or `testing/`.
- The entry holds real code (the public functions, the orchestration), not only re-exports. When code outside needs an internal type, the entry re-exports that one type.
- No `index.ts` barrels. An import names the entry file (`verify/verify.ts`). `index.ts` means a registry, an ordered list of things, and only these three: `apps/server/src/nodes/core/index.ts`, `apps/server/src/db/migrations/index.ts`, `apps/server/src/mcp/tools/index.ts`. A package's entry point (`packages/shared/src/index.ts`, named in its `package.json` `exports`) is not a barrel.
- The other way round: a folder with fewer than three source files and no sub-folder goes back to being files in its parent.
- Areas themselves (`engine/`, `db/`, `jobs/`) are not module folders, even when one holds a file of its own name (`engine/engine.ts`).

**Rule C: test support is called `testing`.** Builders, fixtures and helpers that tests share live in a `testing.ts` (or `testing.tsx`) beside the tests, or in a `testing/` folder; data files in `fixtures/`. Production code never imports a test, a `testing` file, anything in `testing/` or `fixtures/`, or a file only tests import.

## Layers

The order the check uses is `LAYERS` in `scripts/check-structure.ts`, bottom first. A file belongs to the layer whose entry is the longest prefix of its path, so `engine/verify/verify.ts` is in `engine/verify` while `engine/engine.ts` falls through to `engine`.

Server, bottom to top:

`platform` < `engine/model` < `db` < `engine/events` < `capabilities` < `auth` < `engine/files` < `engine/media` < `engine/encode` < `engine/remote` < `engine/verify` < `nodes` < `workflows` < `plugin-host` < `plugins` < `engine/walk` < `engine/queue` < `engine/pipeline` < `engine` < `metrics` < `settings` < `system` < `rpc` < `http` < `mcp` < `app` < `worker` < `main`

`platform/` imports no other area. `app/` (the composition root) imports everything and nothing imports it.

Web, bottom to top:

- **shared:** `components/`, `hooks/`, `lib/`, `api/`, `assets/`, `styles/`. Imports no feature.
- **features:** `shell/`, `auth/`, `workflows/`, `editor/`, `jobs/`, `libraries/`, `plugins/`, `recycle/`, `settings/`. A feature may import another feature (Biome's `noImportCycles` keeps that acyclic); forbidding it would only grow a `shared/` dumping ground.
- **app:** `App.tsx` and `main.tsx`.
- **site:** `site/`, the website (`apps/web/site.html`, built on its own: [site.md](site.md)). It draws with the app's own parts, so it may import any area; nothing imports it.

Only `App.tsx` imports a page. What two pages share moves to the feature folder's root, or to `components/`, `hooks/` or `lib/` when it knows no feature.

Packages keep their own direction, `shared <- sdk <- contract <- server/web`, checked by `pnpm check-deps`.

## The tree

### `apps/server/src`

```
platform/        leaves with no domain knowledge: logger, config, process guards, build version,
                 fs-ops, child-caps, memory-guard; the official plugin catalog's URLs and keys and
                 the key-list format (deployment defaults config reads). Imports no other area.
db/              open, migrate, backups; testing.ts (createTestDb)
  migrations/    one file per migration, registered in index.ts
  repos/         one file (or module folder) per table group; all SQL lives here
    jobs/        jobs.ts (entry), rows.ts, list.ts, stats.ts, results.ts, trace.ts, journals.ts,
                 prior-runs.ts; testing.ts (a seeded database, job and result builders)
    files.ts     the files table and the fingerprint key
    recycled.ts  the recycle index
capabilities/    ffmpeg and GPU probes
auth/            sessions, tokens, CSRF, cookies, passwords, rate limits, host-check, request-info,
                 the audit log service, accounts (invite and reset links, roles, disabling)
nodes/           registry, remote nodes, availability, the CoreTools interface; core/ (the core nodes)
workflows/       the workflow service, upgrade, subworkflow settings, webhook URLs
  validate/      validate.ts (entry), nodes, outputs, graph, paths, subworkflows, issues, types;
                 testing.ts
plugin-host/     the plugin child process entry (bundled on its own)
plugins/         settings, crypto, installer, errors
  service/       service.ts (entry, PluginService), install, update, catalogs, listing; testing.ts
  trust/         catalogs, signatures, blocklist, guarded HTTP reads
  runtime/       supervisor, process, channel, isolation, limits, restart gate, hooks,
                 check-plugin and its sandbox expectations, dev plugins
  network/       fetch proxy, address policy, catalog-token hosts
  discovery/     discovery.ts (entry, Auto-discover), run, targets, probe, jellyfin-udp; testing.ts
  testing/       build, sign, spawn, global setup, fake child; fixtures/ (the fixture plugins)
script-host/     the Script node sandbox: main.ts (the child process entry, bundled on its own)
                 and host.ts (the process), sandbox.ts (one QuickJS run), protocol.ts, script-host.ts (ScriptHost, the
                 server side: start, queue, recycle), check.ts (`--check-script-host`);
                 testing/probe-host.ts (the host with a probe, bundled on its own)
engine/
  model/         what to do to a file: model.ts (entry, re-exports what code outside uses),
                 changes.ts, render.ts, targets.ts, retarget.ts, fallback.ts, streams.ts (the
                 stream helpers they share). Imports nothing but platform.
  events.ts      the event bus types
  files/         touching the library: fingerprint, paths, replace, recycle, restore, sweep,
                 test outputs and their browser preview
  media/         reading a file: probe, media info, NFO, posters, content hash
  encode/        the ffmpeg child: process, progress, stall guard, log condensing
  remote/        remote workers, the server's side: protocol (the bodies both ends share),
                 argv (the argv a worker runs, checked on both ends), hub (leases behind the
                 spawner seam), remote-process, upload, slots (the workers' encode slots and
                 states); testing.ts
  verify/        verify.ts (entry), media (ffprobe runs, stream durations), durations, stream
                 checks, decode checks, types; testing.ts
  walk/          walk.ts (entry), check-source, already-processed, load-workflow, plugin context,
                 model diff (what a plugin build hook changed), types (the walk's results)
  queue/         queue service, scheduler, catch-up, media pass, run hours
  pipeline/      pipeline.ts (entry), core, prepare, plan, encode, remote (the plan for a
                 worker's slot), output, steps, branches, trace, types; testing.ts (the harness)
  savings/       savings.ts (entry, SavingsService): likely savings, a workflow walked in the
                 background on stored probes, sized by measured results (ratios, signature,
                 file-outcome); testing.ts
  engine.ts      EngineService, which wires the above
  testing/       builders.ts (probeOf, fileOf, capsOf); fixtures.ts (the real-ffmpeg fixtures,
                 tempDir)
metrics/         the Prometheus catalogue, recorder and service
settings.ts      the settings service
system/          health, app update, folder browsing
rpc/             context, middleware, router, handlers, redaction
  procedures/    one file per contract router, same names
http/            plain Hono routes only
mcp/             the MCP server; tools/ (registered in index.ts)
app/             the composition root: app, bootstrap, deps, exit code, the --reset-admin command;
                 testing/ (createTestApp, send)
worker/          a remote worker (TRANSCODA_MODE=worker): worker.ts (entry, the loop), main.ts
                 (start and --worker-health, called by main.ts), client, run-lease (one lease),
                 argv (what it agrees to run), health. No database, routes or plugins
main.ts          the process entry
```

### `apps/web/src`

```
main.tsx, App.tsx   providers and routes
shell/              app chrome: Shell, ActivityButton, AuthLayout
auth/               the auth provider, use-auth, LoginPage, SetupPage, InvitePage, HostNotAllowedPage
workflows/          WorkflowsPage, NewWorkflowPage, EmptyWorkflows, the bundled examples,
                    activation (ActivateDialog, ActivationControl)
editor/             EditorPage/, model/ (pure), flow/ (React Flow, on-node rows), ui/, trace/;
                    LibrarySelect.tsx, which the card and the inspector share
jobs/               JobsPage/, JobPage/, RunPage/, and what those pages share at the root
libraries/          LibrariesPage, LibraryPage, LibraryFilePage, and their shared parts
plugins/            PluginsPage/ and its parts
recycle/            RecyclePage, RestoreButton
settings/           SettingsPage and its sections
components/         primitives only: Dialog, Toast, Icon, Chips, Loading, NotFound, ...
api/, hooks/, lib/   shared
styles/             every stylesheet, imported in order from styles/index.css
testing/            test setup, render helpers, fixtures
site/               the website: its page, the replayed run and its own stylesheet
```

There is no pages folder: each page lives in its feature. Stylesheets stay in `styles/` because they are one global cascade in a fixed order ([web-ui.md](web-ui.md)); name a new one after the feature it serves (`jobs-*.css`).

## The page pattern

Rule B applied to a React page:

```
jobs/JobPage/
  JobPage.tsx            the route component: load, guard states (Loading, NotFound, error),
                         compose the sections. Aim for under 300 lines.
  JobPage.test.tsx       the page's main states
  JobPage.plan.test.tsx  one more test file per topic
  JobHead.tsx            a section only this page uses, with JobHead.test.tsx beside it
  use-job-actions.ts     a page-only hook: the state, effects and handlers for one concern
  testing.tsx            render helpers and fixtures for this page's tests
```

- A page that fits in one file of about 400 lines stays a file (`RecyclePage.tsx`). It becomes a folder with its first private component or hook.
- A component or hook a second page uses moves to the feature root. One that a second feature uses stays in its feature root; only something with no feature knowledge goes to `components/` or `hooks/`.
- State and handlers leave a big page component as hooks named for the concern (`use-editor-save.ts`), not for the page.
- Folder names are kebab-case; a component's module folder is PascalCase, like its entry file.

## Test names

- A test sits beside its subject: `<subject>.test.ts` for `<subject>.ts`, and `<subject>.<topic>.test.ts` for a further file on the same subject (`jobs.history.test.ts`, `pipeline.gates.test.ts`, `paths.property.test.ts`, `pipeline.real.test.ts`). No `__tests__` folders.
- A test with no subject file (a docs sync test, a check over the whole source tree, an end-to-end flow) is listed in `orphanTests` in `scripts/structure-allowlist.json`. Don't add to that list: give a new test a subject. A CSS guard sits in `styles/`, named after the stylesheet it reads, or after `index.css` when it reads them all (`index.type-scale.test.ts`).
- A test split by topic shares its setup through the folder's `testing.ts`.

## One name per router

The contract's routers set the vocabulary: `auth`, `tokens`, `audit`, `users`, `settings`, `system`, `fs`, `nodes`, `workflows`, `libraries`, `jobs`, `queue`, `runs`, `recycle`, `events`, `plugins`. A procedure file, a repository file, an MCP tool file and a web feature folder that serve one router use its name, and a split test uses it as its first part (`jobs.history.test.ts`).

| Contract router | Server procedure | Server implementation | Web |
| --- | --- | --- | --- |
| `workflows` | `rpc/procedures/workflows.ts` | `workflows/` | `workflows/`, `editor/` |
| `jobs`, `queue`, `runs` | same names | `engine/queue/`, `engine/pipeline/`, `db/repos/jobs/` | `jobs/` |
| `libraries` | `rpc/procedures/libraries.ts` | `engine/queue/` (scan, catch-up), `engine/savings/`, `db/repos/libraries.ts`, `db/repos/library-files.ts`, `db/repos/library-savings.ts` | `libraries/` |
| `recycle` | `rpc/procedures/recycle.ts` | `engine/files/` | `recycle/` |
| `plugins` | `rpc/procedures/plugins.ts` | `plugins/` | `plugins/` |
| `settings`, `tokens`, `audit`, `users`, `system`, `fs` | same names | `settings.ts`, `auth/` (`auth/audit.ts` for the audit log, `auth/accounts.ts` for users), `system/` | `settings/` |

## File size

The hard budget is 1200 lines for any file ([conventions.md](conventions.md#file-size)). On top of it, a source file (tests and fixtures aside, CSS included) has a soft limit of 800 lines, so a file becomes a module folder long before the budget. The files above 800 when the limit came in are in `softSizeLimit` with their line count, which works like the file-size allowlist: it may only go down.

## The check

`pnpm check-structure` (`scripts/check-structure.ts`, part of `pnpm check`, well under a second) reads every file under `apps/*/src` and `packages/*/src`, resolves each relative import and each `@transcoda/*` import to a file, and checks the rules above. It also reads `AGENTS.md` and every `docs/dev/*.md`, this doc included, and fails on a back-ticked path that does not exist. It has no dependencies; its tests are in `scripts/check-structure.test.ts`.

Two pieces of data drive it:

- **The tables** at the top of `scripts/check-structure.ts`: `LAYERS` (each app's layers, bottom first, as path prefixes), and `REGISTRIES` (the three `index.ts` files). A new area or a new web shared folder gets an entry here; a file in no layer fails the check.
- **The allowlists** in `scripts/structure-allowlist.json`: what broke each rule before the check existed. Each list only shrinks. An entry the code no longer needs fails the check until it is removed, so fixing the code and removing its entry go in the same pull request. Never add an entry to get past a failure.

| List | Key | Rule |
| --- | --- | --- |
| `upwardImports` | `importer -> imported` | Rule A |
| `moduleEntryImports` | `importer -> imported` | Rule B, entry only |
| `barrels` | file | Rule B, no `index.ts` |
| `testSupportImports` | `importer -> imported` | Rule C, production never imports test code |
| `testSupportNames` | file, or folder ending in `/` | Rule C, test support under another name |
| `pageImports` | `importer -> imported` | only `App.tsx` imports a page |
| `folderNames` | folder | kebab-case or a component's PascalCase |
| `smallFolders` | folder | at least three source files or a sub-folder |
| `orphanTests` | test file | test names |
| `softSizeLimit` | file: lines | the 800-line soft limit |
| `docPaths` | `doc: path` | back-ticked paths exist (for a path in another repository) |

### Fixing a failure

- **"… imports … a higher layer"**: move what you need down to the importer's layer or lower, or let the higher layer pass it in (a parameter, a callback, an interface the lower layer declares and the higher one implements).
- **"… is in no layer"**: add the new folder (or file) to the right layer in `LAYERS`. A new area needs a place in the order; say why in the pull request.
- **"… inside the module folder …"**: import the entry instead. If code outside needs something the entry does not export, export it from the entry.
- **"… is an index file"**: rename it after its folder (`verify/verify.ts`) and update the imports.
- **"… which is test code"**: production code needs something that lives in test support. Move that part into a production module, and let the test support import it from there.
- **"… only tests import it"**: it is test support. Move it into a `testing.ts` beside the tests that use it, or a `testing/` folder; if it is dead code, delete it.
- **"… only … App.tsx imports a page"**: move what both pages use to the feature root.
- **"a folder name …"**: rename the folder to kebab-case, or give a PascalCase folder its same-named component.
- **"… and no sub-folder"**: move the files up into the parent folder, with their tests.
- **"… is named after no source file beside it"**: rename the test after its subject, with a dot part for the topic.
- **"… over the soft limit"**: split the file into a module folder (Rule B). Listed files fail when they grow, and when they shrink until their number is lowered.
- **"… names `…`, which does not exist"**: you moved or deleted a file a doc names. Update the doc in the same pull request.
- **"… no longer breaks the rule: remove the entry"**: you fixed something. Delete the entry from `scripts/structure-allowlist.json`.

A move pull request updates the paths in the allowlists and in `LAYERS` along with the files, and the paths this doc names; the check names every entry that no longer matches.

## How the layout came about

The layout was reached in thirteen steps, one or more pull requests each, all done:

- [x] 1. The check and this doc.
- [x] 2. Server: `platform/`, `app/` and `system/`; host check and request info into `auth/`.
- [x] 3. Server: fix the upward imports (`fingerprintKey` into the repository layer, the official plugin constants out of `plugins/`, `CoreTools` into `nodes/`).
- [x] 4. Server: `engine/` sub-areas, part 1: `model/`, `files/`, `media/`, `encode/`.
- [x] 5. Server: `engine/` sub-areas, part 2: `verify/`, `walk/`, `queue/`, `pipeline/`, `testing/`.
- [x] 6. Server: `plugins/` sub-folders (`trust/`, `runtime/`, `network/`) and its test support into `testing/`.
- [x] 7. Server splits, one pull request each: the jobs repository, the plugin service, workflow validation and verify became module folders.
- [x] 8. Server: test names in the dot form; split the over-budget tests.
- [x] 9. Web: `shell/`, the test folder to `testing/`, the CSS guard tests into `styles/`.
- [x] 10. Web: pages into their features, in three pull requests; then delete the pages folder.
- [x] 11. Web splits: the editor page's hooks, the jobs page, the over-budget page tests, the two largest stylesheets.
- [x] 12. Packages: the shared workflow folder to `workflows/`; the contract test split into a test beside each router file.
- [x] 13. Tighten: module folders entered only through their entry, test support named `testing`, tests named after their subject, `settings.ts` and the web `lib/` tables out of one-file folders, and this doc's paths checked too.
