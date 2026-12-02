# Script nodes: the sandbox and the gate

The rules for `core:script` (#477). User docs: [script-node.md](../script-node.md). The threat model is [plugins-threat-model.md](plugins-threat-model.md#the-script-sandbox).

## Where the code is

| What | Where |
| --- | --- |
| Header parser, limits, facts type, `nodeOutputsOf`, `scriptChanges` | `packages/shared/src/workflows/script.ts` |
| Value types, their port types, the check of returned values | `packages/shared/src/workflows/script-values.ts` |
| The node (`decide`, `scriptFacts`) | `apps/server/src/nodes/core/script.ts` |
| The steps before it (`facts.steps`), its values for later nodes (`scriptValuePorts`) | `apps/server/src/engine/walk/script-steps.ts` |
| Validation (empty code, header, parameters, no linked code, values read after the node) | `apps/server/src/workflows/validate/scripts.ts` |
| The child process: entry and one run | `apps/server/src/script-host/main.ts` (entry), `host.ts`, `sandbox.ts`, `protocol.ts` |
| The server side: start, queue, recycle | `apps/server/src/script-host/script-host.ts` (`ScriptHost`, `deps.scripts`) |
| The in-image check | `apps/server/src/script-host/check.ts` (`--check-script-host`), `apps/server/src/script-host/testing/probe-host.ts`, `scripts/check-script-host-image.sh` |
| Save gate, audit, version marker | `apps/server/src/rpc/script-gate.ts` |
| Acceptance (hashes) | `apps/server/src/workflows/scripts.ts`, `db/repos/scripts.ts`, migration `0035_script_acceptance.ts` |
| The facts shape the editor completes (`SCRIPT_FACTS_SHAPE`, its own entry `@transcoda/shared/script-facts`) | `packages/shared/src/workflows/script-facts.ts` |
| Editor | `apps/web/src/editor/ui/ScriptInspector.tsx`; ports through `nodeDef` (`hooks/use-catalog.ts`) |
| Code overlay: preview, draft, Apply, side panel | `apps/web/src/editor/ui/ScriptCodeOverlay.tsx`, `ScriptFactsReference.tsx`, `editor/model/script-facts-reference.ts` |
| Code editor: CodeMirror, suggestions, header problems | `apps/web/src/editor/ui/ScriptCodeEditor.tsx`, `editor/model/script-completions.ts`, `editor/model/script-diagnostics.ts` |

## Two layers of isolation

1. **QuickJS in WebAssembly, fresh per run.** `sandbox.ts` makes a new WebAssembly instance of QuickJS (`quickjs-emscripten-core` with the single-file release-sync variant, pinned exactly) for every run, so nothing a run changed (globals, prototypes, memory) exists for the next one. It sets the memory limit, the stack size and an interrupt handler with the CPU deadline. The memory limit is held by the WebAssembly memory each run gets (`runMemory`): the build's initial 16 MiB, with a maximum 32 MB above it. QuickJS's own limit (`setMemoryLimit`, still set: it refuses any single allocation past it) counts each allocation by `malloc_usable_size`, which Emscripten lacks, so it adds only the fixed overhead and never stopped a script: before #510 a run that filled its memory grew the WebAssembly memory to 2 GiB. No host function is handed in: `console` is JavaScript inside the sandbox that fills a private capped list. `facts` and `params` go in as JSON text and are parsed and deep-frozen inside. The prelude takes `JSON`, `Object.freeze` and the string and array methods it needs before the script runs, so a script that replaces them changes only its own copies. Answers are read back as strings of bounded length. Promises are never run (no pending-job loop); a promise answer is an error. A runtime is never disposed: QuickJS asserts on a runtime that ended in an error, so the whole instance is dropped instead.
2. **The script host process.** `script-host/main.ts` (all of it in `host.ts`) runs as a plugin host does (`forkHost` in `plugins/runtime/process.ts`, `bundlePath: null`): `setpriv` to a plugin user from the same `HostUids` range as plugin hosts (shared through `PluginSupervisor.hostUsers`), no capabilities, `no_new_privs`, niced, first for the OOM killer; only `PATH` and `NODE_ENV` in its environment; the framed fd 3 channel. Node runs with `--permission`, a read grant for its own file only, `--disallow-code-generation-from-strings`, a 96 MB V8 heap and `--expose-gc`: after each answer the host runs a full collection, which frees that run's WebAssembly memory (V8's small heap rarely collects on its own, so several runs' 48 MiB memories stayed resident, up to 234 MiB, close to the RSS cap). Once QuickJS is loaded the host drops even that read grant and exits if the file is still readable. The server checks its identity (`isolationViolation`) before the first run.

How it differs from the plugin host, and why:

- No bundle and no `init`: the host loads nothing but itself, and says `ready` once QuickJS is warm.
- No fetch proxy, no settings, no secrets: a script gets data, never a capability.
- One process, runs one at a time (`ScriptHost.run` queues). A run takes milliseconds; a pool would only add processes.
- Replaced after `RECYCLE_AFTER_RUNS` (50) runs, when its resident memory passes `MAX_RSS_MB` (256 MiB; checked after every run, and every 500 ms during one, which it then stops with a memory error: QuickJS's WebAssembly memory is outside the 96 MB V8 heap), after a run that needed a host-level recovery (`recycle: true`, such as a stack overflow inside the WebAssembly engine), after a bad frame or message, after a crash, and after the watchdog (CPU limit plus 2 s) fired. A plugin host lives as long as its plugin is enabled.

`TRANSCODA_SCRIPTS=false` creates no `ScriptHost` and makes `nodeAvailability` report the node unavailable, so validation refuses it (`NODE_UNAVAILABLE`) and activation fails.

## Limits

`SCRIPT_LIMITS` in `packages/shared/src/workflows/script.ts` is the one source: 1 s CPU (QuickJS interrupt), 32 MB QuickJS memory, 256 KB stack (below the WebAssembly engine's own, so QuickJS reports the overflow), 20,000 characters of code, 8 outputs, 16 parameters, 8 values, 20 console lines of 500 characters, a 300-character reason, a 4 KB answer (values included), 1,000 characters per text value. The server checks the answer against the header again (`decide` in `nodes/core/script.ts`): an id that is not a declared output, or values that do not check (`checkScriptValues`), leave by Error.

## Outputs come from the header

A Script node's outputs are its header's `@output` lines, then its own Error. Everything that asks for a node's outputs goes through `nodeOutputsOf(type, outputs, settings)` (server: validation, finish order; web: `nodeDef`), so a header change redraws the ports and an edge from an output that is no longer declared is `UNKNOWN_PORT`. Script code can't follow a shared value and a parent's Run node can't override it (`NOT_OVERRIDABLE`): code changes only on its own node, where the gate sees it.

## The code editor

The inspector shows a read-only preview of the code (its first lines, comments and header words drawn apart by a few classes, no parser) and an **Edit code** button (**View code** when the code is locked). The button opens `ScriptCodeOverlay`, a `Dialog` with `full` (nearly the whole window; the whole screen below 640 px), which holds the code as a draft: **Apply** (and closes) or Ctrl/Cmd+S (and stays open) hands it to the same `setSettings` write, with the same `coalesce` key, that the inline field used; Close, Escape or the browser's back gesture with a draft not applied asks first ("Discard your changes?"). Focus returns to the button. A key CodeMirror used (Escape closing its suggestions or its search) does not close the overlay: `Dialog` ignores an Escape whose default was prevented.

The editor is CodeMirror 6 (`ScriptCodeEditor.tsx`), in a chunk of its own: the overlay loads it with `React.lazy` when it opens, and shows a plain text field until it is in. If the chunk fails to load (a tab left open across an update asks for a chunk the new build no longer has), the plain field stays and says to reload. The facts reference (`ScriptFactsReference.tsx`, walked from `SCRIPT_FACTS_SHAPE` by `model/script-facts-reference.ts`) rides in the same chunk, re-exported from `ScriptCodeEditor.tsx`: two lazy modules would make Rolldown split what they share with the main chunk into a third. Nothing else imports `@codemirror/*`, so the main bundle does not carry it. The editor only edits text; the browser never evaluates the code.

- **Editing:** line numbers, folding, bracket matching and closing, the active line, matches of the selection, search (`@codemirror/search`, Ctrl/Cmd+F), and CodeMirror's undo history, which lives as long as the overlay is open.
- **Suggestions** (`editor/model/script-completions.ts`, pure): the header lines and their types; `facts.` from `SCRIPT_FACTS_SHAPE`; `params.` from the header's `@param` lines; output ids after `return` and in strings that answer `decide`; the keys of `decide`'s or `compute`'s answer. CodeMirror's syntax tree says whether the cursor is in code, a comment or a string.
- **The facts shape** is typed against `ScriptFacts` (`ShapeOf` in `script-facts.ts`), the type `scriptFacts` builds the facts with, so a field added to or removed from the facts fails the type check until the shape describes it; `nodes/core/script.test.ts` also compares the keys of real facts with it. A change of meaning is a new `SCRIPT_FACTS_VERSION`, as for any node's settings.
- **Header problems** (`editor/model/script-diagnostics.ts`): `parseScriptHeader`'s `problems`, placed with its `problemLines`, are underlined on their lines; validation reports the same sentences.
- **Keyboard:** Tab indents; Ctrl+M (Shift+Alt+M on a Mac) toggles CodeMirror's tab-focus mode, so Tab moves focus on. Escape closes the overlay. Ctrl+Space asks for suggestions. The editor is named "Code" and the overlay is described by its hint, which says so.
- **Read-only** without `workflows:scripts`, on a past version and below 1024 px: the overlay is titled "Script code (read only)" and has no Apply; the code can still be focused, selected, searched and read, but not changed.
- **Colours** come from the tokens in `styles/editor-script.css`, which matches CodeMirror's own theme selector for selector; the syntax colours are the node kind colours.

## Values for later nodes

A header's `@value <id> <type>` lines (#508) declare values the script returns: `text`, `number`, `boolean`, `language`, or a choice (`low|high`); a trailing `?` lets it be null. `decide` returns them as `{ output, values }`; a header with values and no `@output` is a compute script: the sandbox calls `compute(facts, params)` (the run message's `entry`, protocol version 2), its answer is the values, and the file leaves by Next (`SCRIPT_NEXT_PORT`).

They reuse the data-port mechanism, nothing new:

- Each value is a `data:*` output of the node (`nodeOutputsOf`, after Error): `language` is `data:language`, so it feeds the language inputs core nodes have; a choice is `data:text`. Ports must match exactly, as for any data edge.
- The node checks the values (`checkScriptValues`: every declared value of its type, a nullable one may be missing, nothing undeclared) and puts them in `findings.values`. The walk copies them into the data memo under the node's key when it decides (`scriptValuePorts`), so a later node's `dataFor` reads them like a data node's memoised outputs, in the decide and the build. On Error every value is `'unknown'`.
- Validation (`checkScriptValueEdges`, `SCRIPT_VALUE_BEFORE`) refuses a data edge from a value to a node the file can reach without passing the Script node first (before it, beside it, around it, or a data node off the path), so a reader never runs before the value is set.
- A later Script node sees them in `facts.steps[].values`.
- The trace shows them as the node's findings and on its data edges; `get_job` gives them as `decisions[].values` on the Script node's decision (source `script`) and quotes text values.

Values are data: JSON from the sandbox, parsed by the server and checked against declared types; nothing evaluates them, and they never become code or settings. The code that writes them is under the same gate, acceptance and limits as any script.

## The save gate

`workflows.create` and `workflows.save` compare the Script node code of the graph as stored with the base version (create: with nothing) by node id, byte for byte (`scriptChanges`, through `gateStoredScripts`). The gate reads the new version back inside the save's transaction and a refusal rolls it back, so a linked shared value copied into the settings, or a restored graph's upgrade, can't put code past it. A Script node whose code follows a shared value (`links.script`) is refused for everyone. Added or changed code needs `workflows:scripts`; `workflows:write` never implies it. A session without it gets "Adding or changing Script node code needs an admin (the "workflows:scripts" permission)", a token `... the token needs the "workflows:scripts" scope`. Removed code and unchanged code need nothing more. MCP tools call the same procedures, so they get the same gate.

A save with any change records `script_changes` (`{ added, changed, removed }`) on the version, shown as "script changed" in the version history, and a `workflow.script_changed` audit entry (the actor and token come from `recordAudit`).

## Acceptance

`accepted_scripts` holds SHA-256 hashes of accepted code. A save that writes code in an admin's own session accepts it (`acceptsOnSave`); a save through a token (the REST API, MCP), even one with the `workflows:scripts` scope, and `workflows.create` with a graph (an import, an API or MCP create) do not. `workflows.activate` refuses with `SCRIPTS_NOT_ACCEPTED` while any code in the version, or in a sub-workflow version it pins (any depth), is not accepted; the error carries the code to review. `workflows.acceptScripts` (admin session only, `requireHumanPermission('workflows:scripts', …)`) accepts everything in a version and records `workflow.scripts_accepted`. The activation dialog shows the code and calls it before activating.

## Proof in the image

`node /app/server/main.js --check-script-host /app/server/fixtures/script-host-probe.js` (`script-host/check.ts`) checks the outer layer where it runs. `/app/server/fixtures/script-host-probe.js` is the real host (`host.ts`) bundled with a probe (`testing/probe-host.ts`, built only with `TRANSCODA_BUILD_FIXTURES=1`): once the host says `ready`, the probe tries from inside the process what an escaped script would, and writes its answers to stderr. The real `script-host.js` (`main.ts`) has no such hook. The check starts `ScriptHost`s over it, as the server does (the plugin users, setpriv, the flags, the environment), and fails unless:

- every host ran as a plugin user, not the server's uid, with no capabilities, `no_new_privs`, niced and first for the OOM killer (`/proc`), started with only `PATH` and `NODE_ENV`;
- from inside, the probe reads nothing (its own file, its folder, the node binary, `/etc/passwd`, `/proc/self/environ`), writes nothing, starts no process, worker, addon, WASI or inspector, gets no `process.binding`, no `eval` or `new Function` from strings, no `fetch`, cannot signal the server, sees only `PATH` and `NODE_ENV`, has exactly the host's flags and a V8 heap limit under 256 MB (Node 26 reports 108 on Linux for the 96 MB old space);
- the network is closed: TCP, TLS and Unix connects, a TCP listen, UDP bind and send, an HTTP request and both DNS calls all fail with `ERR_ACCESS_DENIED` (Node 26's permission model refuses sockets without `--allow-net`);
- for both entries, `decide` and `compute`: a plain run answers (an output, values), an endless one times out, and 100 runs that each fill the 32 MB limit (alternating between the two) all fail as out of memory, served 50 by one process and 50 by the next;
- the host's resident memory, sampled every 25 ms through those 100 runs, peaks at no more than 85% of `MAX_RSS_MB` (217.6 of 256 MiB; `RSS_MARGIN`), and the container's memory limit (cgroup `memory.max`, when set) is above the cap, so the host is replaced before the kernel's OOM killer acts;
- with a cap every host is over, the RSS watchdog replaces the host after a short run and kills it during a long one (that run fails as out of memory).

`scripts/check-script-host-image.sh` runs it with the compose file's flags and `--memory=512m`, checks the main fields of the JSON again with `jq` and prints the RSS numbers. With no argument it builds `docker/Dockerfile` first. CI runs it in `script-host-image.yml` on pull requests that touch the script host, the plugin host's process code or the image, and in `docker.yml`'s `sandbox` job on the pushed image (amd64 and arm64, natively).

Measured on Node 26.13.1, natively on arm64: before the WebAssembly memory cap, the first run that filled its memory took the host past 256 MiB (the watchdog killed it, a QuickJS `setMemoryLimit` of 8 MB made no difference); with the cap but without the collection after each run, the peak was 234 MiB; with both, 180 to 210 MiB (an idle host is about 95 MiB, the median after a run 140 to 150 MiB), so the cap leaves about 45 MiB.

## Tests

- `script-host/sandbox.test.ts`: escapes (no host globals, no `Function` or `eval` from strings, no module loader, frozen facts, prototype changes that do not outlive a run, a replaced `console` or `JSON`), every limit.
- `script-host/check.test.ts`: `checkScriptHost` against the real probe host, as the server's user (fewer runs), and its expectations.
- `script-host/script-host.test.ts`: the real process (built by the vitest global setup), timeouts, recycling, a dead host, the identity check and the flags, with a fake fork.
- `rpc/script-gate.test.ts`: the gate through a session, a token and MCP, the audit entries and version marker, acceptance and the off switch.
- `engine/pipeline/pipeline.script.test.ts`: a dry run decided by a real script host; a value read by Keep languages, and one that does not check.
- `workflows/validate/validate.scripts.test.ts`: values read before, around and after the node, port types.
- `packages/shared/src/workflows/script-values.test.ts`, `engine/walk/script-steps.test.ts`: the value check, the memo and `facts.steps`.
