// The plugin host: one process per enabled plugin, forked by the server under Node's permission
// model (no fs, child_process, worker, addon, wasi or inspector). argv: [bundlePath]; env: PATH and
// NODE_ENV only. Every message the host sends is redacted of the integration's secrets first.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  type AnyNodeDefinition,
  createCache,
  declarativePlugin,
  integrationMetadata,
  isDeclarativeText,
  type LogLevel,
  nodeMetadata,
  type PluginCache,
  type PluginContext,
  parseSettings,
  pluginManifest,
  secretPaths,
  secretUrlPaths,
  type TranscodaPlugin,
  triggerMetadata,
} from '@transcoda/sdk';
import {
  capLogText,
  type FetchInput,
  type FetchResult,
  type HostMessage,
  type JsonValue,
  type PathMapping,
  PathMappingSchema,
  type PluginLimitsSchema,
  type PluginManifest,
  PROTOCOL_VERSION,
  parseServerMessage,
  SECRET_PLACEHOLDER,
  type ServerMessage,
} from '@transcoda/shared';
import { z } from 'zod';
import { createHostContext } from './context.ts';
import {
  capMessage,
  createFetchWaiters,
  errorResult,
  FETCH_TOO_LARGE,
  fetchTooLarge,
  okResult,
} from './messages.ts';
import {
  createRedactor,
  createTokenizer,
  redactJson,
  type SecretEntry,
  tokenizeJson,
} from './redact.ts';

type Limits = z.infer<typeof PluginLimitsSchema>;
type JsonObject = Record<string, JsonValue>;
type Hook = 'decide' | 'build' | 'finish' | 'data' | 'run';

const FATAL_EXIT_CODE = 70;
const MAX_MIGRATED_BYTES = 256_000;
const bundlePath = process.argv[2] ?? '';
const ownEntry = fileURLToPath(import.meta.url);

let plugin: TranscodaPlugin | null = null;
let limits: Limits | null = null;
let settings: JsonObject = {};
let mappings: PathMapping[] = [];
let cache: PluginCache | null = null;
let redact: (text: string) => string = (text) => text;
/** The fetch channel's rewriting: secrets become tokens the server substitutes back. */
let tokenize: (text: string) => string = (text) => text;
let initialised = false;
let dying = false;
const fetches = createFetchWaiters();

function sendRaw(message: HostMessage): void {
  process.send?.(capMessage(message));
}

function send(message: HostMessage): void {
  sendRaw(message);
}

/** Sends `fatal`, then exits 70 once the message is flushed. */
function fatal(reason: string): void {
  if (dying) return;
  dying = true;
  const message: HostMessage = {
    v: PROTOCOL_VERSION,
    id: 'host',
    type: 'fatal',
    reason: redact(reason),
  };
  const exit = () => process.exit(FATAL_EXIT_CODE);
  if (typeof process.send !== 'function' || !process.connected) {
    exit();
    return;
  }
  try {
    process.send(capMessage(message), exit);
  } catch {
    exit();
  }
}

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function toJson(value: unknown): JsonValue {
  return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as JsonValue);
}

function asObject(value: JsonValue): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function sendLog(level: LogLevel, message: string, jobId: string | null): void {
  const text = capLogText(redact(message));
  send({ v: PROTOCOL_VERSION, id: 'log', type: 'log', level, message: text, jobId });
}

interface CallState {
  id: string;
  /** Set by a `cancel` for this id: its fetches fail and its answer is dropped. */
  cancelled: boolean;
}

/** The server message being handled; follows unawaited work started by that handler. */
const currentCall = new AsyncLocalStorage<CallState>();
/** Calls whose handler has not finished yet. */
const inflight = new Map<string, CallState>();

let fetchCounter = 0;
async function sendFetch(input: FetchInput): Promise<FetchResult> {
  fetchCounter += 1;
  const id = `fetch-${fetchCounter}`;
  if (currentCall.getStore()?.cancelled === true) {
    return { ok: false, error: { kind: 'failed', message: 'the call was canceled' } };
  }
  const clean = tokenizeJson(tokenize, toJson(input)) as FetchInput;
  const callId = currentCall.getStore()?.id ?? null;
  const message: HostMessage = { v: PROTOCOL_VERSION, id, type: 'fetch', callId, input: clean };
  if (fetchTooLarge(message)) return FETCH_TOO_LARGE;
  const answer = fetches.wait(id);
  send(message);
  return answer;
}

function contextFor(job: { id: string; attempt: number } | null, dryRun: boolean): PluginContext {
  if (limits === null) throw new Error('host is not initialized');
  cache ??= createCache({ entries: limits.cacheEntries, bytes: limits.cacheBytes });
  return createHostContext({
    settings,
    limits,
    mappings,
    sendFetch,
    sendLog,
    dryRun,
    job,
    cache,
  });
}

function jobOf(value: JsonValue | undefined): { id: string; attempt: number } | null {
  const o = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  if (o === null || typeof o.id !== 'string') return null;
  return { id: o.id, attempt: typeof o.attempt === 'number' ? o.attempt : 1 };
}

function integrationSchema(): JsonValue | null {
  return plugin?.integration ? integrationMetadata(plugin.integration).settingsSchema : null;
}

/** Secrets of candidate settings seen by `test`/`validate`; bounded, oldest dropped first. */
const MAX_EXTRA_SECRETS = 32;
const extraSecrets = new Map<string, { path: string; url: boolean }>();

/** The secret values of `values`, a secret url (`secretUrl()`) marked as one. */
function secretEntries(values: JsonObject): SecretEntry[] {
  const schema = integrationSchema();
  if (schema === null) return [];
  const urls = secretUrlPaths(schema);
  return secretPaths(schema).flatMap((path) => {
    const value = values[path];
    return typeof value === 'string' ? [{ path, value, url: urls.includes(path) }] : [];
  });
}

function rememberCandidate(values: JsonObject): void {
  for (const { path, value, url } of secretEntries(values)) {
    extraSecrets.delete(value);
    extraSecrets.set(value, { path, url: url === true });
    if (extraSecrets.size > MAX_EXTRA_SECRETS) {
      const oldest = extraSecrets.keys().next();
      if (!oldest.done) extraSecrets.delete(oldest.value);
    }
  }
  refreshRedactor();
}

function refreshRedactor(): void {
  const entries = [
    ...secretEntries(settings),
    ...[...extraSecrets].map(([value, { path, url }]) => ({ path, value, url })),
  ];
  redact = createRedactor(entries.map((e) => e.value));
  tokenize = createTokenizer(entries, redact);
}

function mappingsIn(values: JsonObject): PathMapping[] {
  const schema = integrationSchema() as { properties?: Record<string, JsonObject> } | null;
  return Object.entries(schema?.properties ?? {})
    .filter(([, s]) => s['x-transcoda'] === 'path-mappings')
    .flatMap(([key]) => {
      const r = z.array(PathMappingSchema).safeParse(values[key]);
      return r.success ? r.data : [];
    });
}

/** Applies new integration settings: parsed with the plugin's own zod, secrets and mappings re-read. */
function applySettings(incoming: JsonValue): void {
  // A rotated-out secret may still be in a plugin's memory or a cache: keep redacting it.
  rememberCandidate(settings);
  const parsed = plugin?.integration?.settings.safeParse(asObject(incoming));
  settings = parsed?.success ? (parsed.data as JsonObject) : asObject(incoming);
  mappings = mappingsIn(settings);
  cache = null;
  refreshRedactor();
}

function looksLikePlugin(d: unknown): d is TranscodaPlugin {
  if (d === null || typeof d !== 'object') return false;
  const p = d as Record<string, unknown>;
  return (
    typeof p.name === 'string' &&
    typeof p.version === 'string' &&
    typeof p.sdk === 'string' &&
    Array.isArray(p.nodes)
  );
}

/**
 * The permission model's own `drop` and `has`, taken when the host module is evaluated, before
 * the bundle's top-level code runs: `process.permission`'s methods are writable, so a bundle could
 * otherwise turn the drop into a no-op. Null when the host runs without --permission (typed as
 * always present, but undefined then).
 */
const permissionModel = (() => {
  const permission: NodeJS.ProcessPermission | undefined = process.permission;
  if (permission === undefined) return null;
  return { drop: permission.drop.bind(permission), has: permission.has.bind(permission) };
})();

function dropGrants(): void {
  try {
    if (permissionModel === null) throw new Error('the permission model is not enabled');
    for (const path of [bundlePath, ownEntry]) {
      permissionModel.drop('fs.read', path);
      // Fail closed if the grant survived the drop, whatever the reason.
      if (permissionModel.has('fs.read', path)) throw new Error(`${path} is still readable`);
    }
  } catch (e) {
    throw new Error(`could not drop fs.read: ${text(e)}`);
  }
}

function hardenGlobals(): void {
  (globalThis as { fetch: unknown }).fetch = () => {
    throw new Error('use ctx.fetch');
  };
  // `process.binding` is left alone on purpose: under --permission Node itself answers it with
  // ERR_ACCESS_DENIED (the sandbox suite asserts that); deleting it would turn the denial into a
  // TypeError and add nothing.
}

/**
 * A declarative plugin (a JSON document, plugin-sdk.md "Declarative plugins") is read as data and
 * run by the SDK's generic runner: the file is never imported, so none of it runs as code. Null
 * for a JavaScript bundle. The same grants, drop, sandbox and fetch proxy apply either way.
 */
function loadDeclarative(): TranscodaPlugin | null {
  const source = readFileSync(bundlePath, 'utf8');
  if (!isDeclarativeText(source)) return null;
  return declarativePlugin(JSON.parse(source));
}

/** The plugin's manifest, `declarative` only for a document the host read as data. */
function manifestOf(p: TranscodaPlugin, asDocument: boolean): PluginManifest {
  const manifest = pluginManifest(p);
  delete manifest.declarative;
  return asDocument ? { ...manifest, declarative: true } : manifest;
}

async function init(msg: Extract<ServerMessage, { type: 'init' }>): Promise<void> {
  limits = msg.limits;
  // Before the plugin's own top-level code runs, so it cannot capture the real fetch.
  hardenGlobals();
  let loaded: TranscodaPlugin | null;
  try {
    loaded = loadDeclarative();
  } catch (e) {
    return fatal(`could not load the declarative plugin: ${text(e)}`);
  }
  // Decided by how the file was read, never by what the plugin says: a bundle that exports a
  // `declarativePlugin(...)` is still code. The server holds a stored claim to this and to the
  // bytes it verified (plugins-host.md, "Declarative plugins").
  const asDocument = loaded !== null;
  if (loaded === null) {
    let mod: { default?: unknown };
    try {
      mod = (await import(pathToFileURL(bundlePath).href)) as { default?: unknown };
    } catch (e) {
      return fatal(`could not load the plugin bundle: ${text(e)}`);
    }
    if (!looksLikePlugin(mod.default)) return fatal('bundle has no plugin default export');
    loaded = mod.default;
  }
  plugin = loaded;
  try {
    dropGrants();
  } catch (e) {
    return fatal(text(e));
  }
  applySettings(msg.settings);
  let ready: HostMessage;
  try {
    await plugin.setup?.(contextFor(null, false));
    ready = {
      v: PROTOCOL_VERSION,
      id: msg.id,
      type: 'ready',
      manifest: manifestOf(plugin, asDocument),
      nodes: plugin.nodes.map((n) => toJson(nodeMetadata(n))),
      integration: plugin.integration
        ? {
            settingsSchema: integrationMetadata(plugin.integration).settingsSchema,
            allowedOrigins: plugin.integration.allowedOrigins,
            id: plugin.integration.id,
            title: plugin.integration.title,
            requires: plugin.integration.requires ?? null,
          }
        : null,
      triggers: (plugin.triggers ?? []).map((t) => {
        const m = triggerMetadata(t);
        return {
          id: m.id,
          title: m.title,
          description: m.description,
          icon: m.icon,
          settingsSchema: m.settingsSchema,
          auth: toJson(m.auth),
        };
      }),
    };
  } catch (e) {
    return fatal(`plugin setup failed: ${text(e)}`);
  }
  initialised = true;
  send(ready);
}

function issuesToText(issues: Array<{ path: string; message: string }>): string {
  return issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
}

function zodIssues(error: z.ZodError): string {
  return issuesToText(error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
}

function findNode(type: string): AnyNodeDefinition {
  const def = plugin?.nodes.find((n) => n.type === type);
  if (!def) throw new Error(`unknown node type ${type}`);
  return def;
}

/** Same chaining as workflows/upgrade.ts `chainBetween`; the host inlines no server code. */
function migrateSettings(def: AnyNodeDefinition, from: number, values: JsonValue): JsonValue {
  const fail = () =>
    new Error(`no migration path from v${from} to v${def.version} for ${def.type}`);
  if (!Number.isInteger(from) || from > def.version) throw fail();
  let current = from;
  let result = values;
  while (current < def.version) {
    const candidates = (def.migrations ?? []).filter((m) => m.from === current);
    const step = candidates[0];
    if (candidates.length !== 1 || !step || step.to <= current || step.to > def.version) {
      throw fail();
    }
    const next: unknown = step.migrate(structuredClone(result));
    if (
      next !== null &&
      typeof next === 'object' &&
      typeof (next as { then?: unknown }).then === 'function'
    ) {
      throw new Error(
        `migration v${step.from} to v${step.to} of ${def.type} returned a promise: migrations must be synchronous`,
      );
    }
    result = next as JsonValue;
    current = step.to;
  }
  return result;
}

function hookContext(raw: JsonValue): Record<string, unknown> {
  const base = asObject(raw);
  const job = jobOf(base.job);
  const pluginCtx = contextFor(job, base.dryRun === true);
  return { ...base, log: (m: string) => sendLog('info', m, job?.id ?? null), plugin: pluginCtx };
}

async function handle(msg: ServerMessage): Promise<JsonValue> {
  if (plugin === null) throw new Error('host is not initialized');
  switch (msg.type) {
    case 'settings':
      applySettings(msg.settings);
      return null;
    case 'validate': {
      if (msg.nodeType === null) {
        if (!plugin.integration) throw new Error('plugin has no integration');
        const candidate = asObject(msg.settings);
        rememberCandidate(candidate);
        const r = plugin.integration.settings.safeParse(candidate);
        if (r.success) {
          const value = asObject(toJson(r.data));
          // The answer never carries a secret value, not even the one the caller just sent.
          for (const { path } of secretEntries(value)) value[path] = SECRET_PLACEHOLDER;
          return { ok: true, value };
        }
        return {
          ok: false,
          issues: r.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
            missing: false,
          })),
        };
      }
      return toJson(parseSettings(findNode(msg.nodeType), msg.settings));
    }
    case 'call': {
      const def = findNode(msg.nodeType);
      const hook: Hook = msg.hook;
      const fn = def[hook];
      if (typeof fn !== 'function') throw new Error(`${def.type} has no ${hook} hook`);
      const incoming =
        msg.nodeVersion === def.version
          ? msg.settings
          : migrateSettings(def, msg.nodeVersion, msg.settings);
      const parsed = parseSettings(def, incoming);
      if (!parsed.ok) throw new Error(`invalid settings: ${issuesToText(parsed.issues)}`);
      const result = await (fn as (ctx: unknown, s: unknown) => Promise<unknown>).call(
        def,
        hookContext(msg.ctx),
        parsed.value,
      );
      return toJson(result);
    }
    case 'migrate': {
      const def = findNode(msg.nodeType);
      const migrated = migrateSettings(def, msg.from, msg.settings);
      const parsed = parseSettings(def, migrated);
      if (!parsed.ok) {
        throw new Error(
          `migrated settings of ${def.type} are not valid for v${def.version}: ${issuesToText(parsed.issues)}`,
        );
      }
      const settings = toJson(parsed.value);
      if (JSON.stringify(settings).length > MAX_MIGRATED_BYTES) {
        throw new Error(`migrated settings of ${def.type} are larger than 256 kB`);
      }
      return { settings };
    }
    case 'test': {
      const integration = plugin.integration;
      if (!integration) throw new Error('plugin has no integration');
      // The candidate settings (maybe unsaved) are used for this call only; their secrets are
      // redacted from now on, the live settings stay as they were.
      const candidate = asObject(msg.settings);
      const parsed = integration.settings.safeParse(candidate);
      if (!parsed.success) throw new Error(`invalid settings: ${zodIssues(parsed.error)}`);
      rememberCandidate(candidate);
      const ctx = { ...contextFor(null, false), settings: parsed.data as JsonObject };
      return toJson(await integration.test(ctx));
    }
    case 'trigger': {
      const trigger = plugin.triggers?.find((t) => t.id === msg.triggerId);
      if (!trigger) throw new Error(`unknown trigger ${msg.triggerId}`);
      const request = asObject(msg.request);
      const parsedSettings = trigger.settings.safeParse(asObject(request.settings ?? {}));
      if (!parsedSettings.success) {
        throw new Error(`invalid settings: ${zodIssues(parsedSettings.error)}`);
      }
      const result = await trigger.handle(
        contextFor(null, false),
        request as never,
        parsedSettings.data,
      );
      return toJson(result);
    }
    case 'hook': {
      const fn = plugin.hooks?.[msg.name];
      if (typeof fn !== 'function') return null;
      const job = asObject(msg.job);
      await fn.call(plugin.hooks, contextFor(jobOf(job), job.dryRun === true), job as never);
      return null;
    }
    case 'cancel':
      return null;
    case 'init':
    case 'fetch-result':
      throw new Error(`unexpected ${msg.type}`);
  }
}

async function onMessage(raw: unknown): Promise<void> {
  const idOf = typeof raw === 'object' && raw !== null ? (raw as { id?: unknown }).id : undefined;
  const parsed = parseServerMessage(raw);
  if (!parsed.ok) {
    if (typeof idOf === 'string') {
      send(errorResult(idOf, redact(`invalid message: ${parsed.parseError}`)));
    }
    return;
  }
  const msg = parsed.message;
  if (msg.type === 'fetch-result') {
    fetches.settle(
      msg.id,
      msg.ok ? { ok: true, response: msg.response } : { ok: false, error: msg.error },
    );
    return;
  }
  if (msg.type === 'init') {
    if (initialised || plugin !== null) {
      send(errorResult(msg.id, 'host is already initialized'));
      return;
    }
    await init(msg);
    return;
  }
  if (!initialised) {
    send(errorResult(msg.id, 'host is not initialized: waiting for init'));
    return;
  }
  if (msg.type === 'cancel') {
    // `id` names the call to abandon; a cancel that names none still gets an answer (a ping).
    const target = inflight.get(msg.id);
    if (target) target.cancelled = true;
    else send(okResult(msg.id, null));
    return;
  }
  const state: CallState = { id: msg.id, cancelled: false };
  inflight.set(msg.id, state);
  try {
    const result = await currentCall.run(state, () => handle(msg));
    if (!state.cancelled) send(okResult(msg.id, redactJson(redact, result)));
  } catch (e) {
    if (!state.cancelled) send(errorResult(msg.id, redact(text(e))));
  } finally {
    inflight.delete(msg.id);
  }
}

process.on('uncaughtException', (e) => fatal(text(e)));
process.on('unhandledRejection', (e) => fatal(text(e)));
process.on('disconnect', () => process.exit(0));
process.on('message', (raw) => {
  onMessage(raw).catch((e: unknown) => fatal(text(e)));
});
