// The script host: the outer layer of the Script node's sandbox (docs/dev/scripts.md), started by
// main.ts. One process, started by the server like a plugin host: the plugin user, Node's permission model with a read
// grant for this file only (dropped once QuickJS is loaded), no network, no child processes, no
// workers, no addons, and only PATH and NODE_ENV in its environment. It holds nothing between runs:
// each run gets a fresh QuickJS WebAssembly instance (sandbox.ts), and the server replaces the
// process after a number of runs and after anything unusual.
import { fileURLToPath } from 'node:url';
import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import {
  SCRIPT_PROTOCOL_VERSION,
  type ScriptHostMessage,
  ScriptRunMessageSchema,
} from './protocol.ts';
import { type ModuleFactory, runInSandbox, runMemory } from './sandbox.ts';

const FATAL_EXIT_CODE = 70;
/** The bundle this runs from (main.ts and this file are one file, `script-host.js`). */
const ownEntry = fileURLToPath(import.meta.url);

type PermissionModel = Pick<NodeJS.ProcessPermission, 'drop' | 'has'>;

/**
 * `--expose-gc`'s collector. A run's WebAssembly memory (up to 48 MiB) is garbage once it has
 * answered, but V8 frees it only on a full collection, which its small heap rarely needs: without
 * this, several runs' memories stay resident and the host nears its RSS cap (MAX_RSS_MB in
 * script-host.ts; measured by `--check-script-host`, #510). Only this process's own code can call
 * it: no script sees a host global.
 */
const collect = (globalThis as { gc?: () => void }).gc ?? null;

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function send(message: ScriptHostMessage): void {
  process.send?.(message);
}

function fatal(reason: string): never {
  process.stderr.write(`script host: ${reason}\n`);
  process.exit(FATAL_EXIT_CODE);
}

const newModule: ModuleFactory = (wasmMemory) =>
  newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }));

/** One run at a time: QuickJS runs synchronously, and the server queues its runs anyway. */
let busy: Promise<void> = Promise.resolve();

async function onMessage(raw: unknown): Promise<void> {
  const parsed = ScriptRunMessageSchema.safeParse(raw);
  if (!parsed.success) fatal('invalid message from the server');
  const msg = parsed.data;
  const { result, recycle } = await runInSandbox(newModule, {
    script: msg.script,
    entry: msg.entry,
    facts: msg.facts,
    params: msg.params,
    limits: msg.limits,
  });
  send({
    v: SCRIPT_PROTOCOL_VERSION,
    id: msg.id,
    type: 'result',
    result,
    ...(recycle ? { recycle: true } : {}),
  });
  // After the answer, so it costs the next run, not this one.
  collect?.();
}

async function start(permissionModel: PermissionModel | null): Promise<void> {
  // Load the WebAssembly once before the grant goes, so every lazy import has happened.
  await newModule(runMemory(1));
  if (permissionModel !== null) {
    permissionModel.drop('fs.read', ownEntry);
    if (permissionModel.has('fs.read', ownEntry)) fatal(`${ownEntry} is still readable`);
  } else if (process.env.NODE_ENV === 'production') {
    fatal('the permission model is not enabled');
  }
  (globalThis as { fetch: unknown }).fetch = undefined;
  process.on('message', (raw) => {
    busy = busy.then(() => onMessage(raw)).catch((e: unknown) => fatal(text(e)));
  });
  send({ v: SCRIPT_PROTOCOL_VERSION, id: 'host', type: 'ready' });
}

/** Starts the host in this process. main.ts calls it first thing. */
export function runScriptHost(): void {
  // Taken before anything else runs, like the plugin host's (plugin-host/main.ts).
  const permission: NodeJS.ProcessPermission | undefined = process.permission;
  const permissionModel =
    permission === undefined
      ? null
      : { drop: permission.drop.bind(permission), has: permission.has.bind(permission) };
  process.on('uncaughtException', (e) => fatal(text(e)));
  process.on('unhandledRejection', (e) => fatal(text(e)));
  process.on('disconnect', () => process.exit(0));
  start(permissionModel).catch((e: unknown) => fatal(text(e)));
}
