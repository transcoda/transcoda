// The script host: the outer layer of the Script node's sandbox (docs/dev/scripts.md). One process,
// started by the server like a plugin host: the plugin user, Node's permission model with a read
// grant for this file only (dropped once QuickJS is loaded), no network, no child processes, no
// workers, no addons, and only PATH and NODE_ENV in its environment. It holds nothing between runs:
// each run gets a fresh QuickJS WebAssembly instance (sandbox.ts), and the server replaces the
// process after a number of runs and after anything unusual.
import { fileURLToPath } from 'node:url';
import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import {
  SCRIPT_PROTOCOL_VERSION,
  type ScriptHostMessage,
  ScriptRunMessageSchema,
} from './protocol.ts';
import { runInSandbox } from './sandbox.ts';

const FATAL_EXIT_CODE = 70;
const ownEntry = fileURLToPath(import.meta.url);

/** Taken before anything else runs, like the plugin host's (plugin-host/main.ts). */
const permissionModel = (() => {
  const permission: NodeJS.ProcessPermission | undefined = process.permission;
  if (permission === undefined) return null;
  return { drop: permission.drop.bind(permission), has: permission.has.bind(permission) };
})();

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function send(message: ScriptHostMessage): void {
  process.send?.(message);
}

function fatal(reason: string): never {
  process.stderr.write(`script host: ${reason}\n`);
  process.exit(FATAL_EXIT_CODE);
}

const newModule = () => newQuickJSWASMModuleFromVariant(variant);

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
}

async function start(): Promise<void> {
  // Load the WebAssembly once before the grant goes, so every lazy import has happened.
  await newModule();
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

process.on('uncaughtException', (e) => fatal(text(e)));
process.on('unhandledRejection', (e) => fatal(text(e)));
process.on('disconnect', () => process.exit(0));
start().catch((e: unknown) => fatal(text(e)));
