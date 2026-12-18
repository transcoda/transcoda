// Declarative plugins (SDK 1.11): a JSON document instead of code. `declarativePlugin` checks the
// document and turns it into an ordinary plugin whose hooks are this file's generic runner, so the
// host runs it in the same sandbox, through the same fetch proxy, with the same secret handling
// as any plugin. Nothing in the document is ever run: requests are templates (see
// declarative-template.ts), and the answer is read, never evaluated.
import type { JsonValue } from '@transcoda/shared';
import { z } from 'zod';
import { fetchErrorKind, type PluginContext, type PluginFetchInput } from './context.ts';
import {
  type DeclarativeNode,
  type DeclarativePluginDocument,
  DeclarativePluginSchema,
  type DeclarativeRequest,
  type IntegrationSetting,
  type NodeSetting,
} from './declarative-schema.ts';
import {
  allSet,
  asText,
  fieldAt,
  type PlaceholderScope,
  parseTemplate,
  placeholdersOf,
  renderJson,
  renderSecretUrl,
  renderText,
  renderUrl,
  TemplateError,
  type TemplateValues,
} from './declarative-template.ts';
import type { FinishRunContext, FinishRunResult } from './engine.ts';
import {
  type AnyIntegration,
  type IntegrationTestFail,
  type IntegrationTestOk,
  pathMappings,
  secret,
  secretUrl,
  url,
} from './integration.ts';
import type { AnyNodeDefinition, NodeMigration } from './node.ts';
import { definePlugin, markDeclarative, type TranscodaPlugin } from './plugin.ts';

export { DECLARATIVE_FORMAT } from './declarative-schema.ts';

/** Where a template sits decides what it may name and how its values are encoded. */
type Place = 'url' | 'query' | 'header' | 'auth' | 'body' | 'message';
const SECRET_PLACES: readonly Place[] = ['query', 'header', 'auth', 'body'];

function settingSchema(s: IntegrationSetting | NodeSetting): z.ZodType {
  let schema: z.ZodType;
  switch (s.type) {
    case 'string': {
      let str = z.string();
      if (s.maxLength !== undefined) str = str.max(s.maxLength);
      schema = s.default !== undefined ? str.default(s.default) : str;
      break;
    }
    case 'number': {
      let num = s.integer ? z.number().int() : z.number();
      if (s.min !== undefined) num = num.min(s.min);
      if (s.max !== undefined) num = num.max(s.max);
      schema = s.default !== undefined ? num.default(s.default) : num;
      break;
    }
    case 'boolean':
      schema = s.default !== undefined ? z.boolean().default(s.default) : z.boolean();
      break;
    case 'enum': {
      const e = z.enum(s.values as [string, ...string[]]);
      schema = s.default !== undefined ? e.default(s.default) : e;
      break;
    }
    case 'url':
      schema = s.default !== undefined ? url().default(s.default) : url();
      break;
    case 'secret':
      schema = secret();
      break;
    case 'secretUrl':
      schema = secretUrl();
      break;
    case 'pathMappings':
      schema = pathMappings();
      break;
  }
  if ('optional' in s && s.optional === true) schema = schema.optional();
  schema = schema.describe(s.description);
  if (s.advanced === true) schema = schema.meta({ 'x-transcoda-advanced': true });
  return schema;
}

function objectOf(fields: Record<string, IntegrationSetting | NodeSetting>): z.ZodObject {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, s] of Object.entries(fields)) shape[key] = settingSchema(s);
  return z.object(shape);
}

interface Checked {
  doc: DeclarativePluginDocument;
  secrets: Set<string>;
  urls: Set<string>;
  /** `secretUrl` settings: only ever the very start of a request url. */
  secretUrls: Set<string>;
}

function fail(where: string, message: string): never {
  throw new TypeError(`declarative plugin: ${where}: ${message}`);
}

/** Every template of a request, with the place it sits in. */
function templatesOf(r: DeclarativeRequest): [Place, JsonValue, string][] {
  const out: [Place, JsonValue, string][] = [['url', r.url, 'url']];
  for (const [k, v] of Object.entries(r.query ?? {})) out.push(['query', v, `query.${k}`]);
  for (const [k, v] of Object.entries(r.headers ?? {})) out.push(['header', v, `headers.${k}`]);
  if (r.auth !== undefined) {
    for (const v of Object.values(r.auth).flatMap((a) =>
      typeof a === 'string' ? [a] : Object.values(a as Record<string, string>),
    )) {
      out.push(['auth', v, 'auth']);
    }
  }
  if (r.json !== undefined) out.push(['body', r.json, 'json']);
  if (r.text !== undefined) out.push(['body', r.text, 'text']);
  return out;
}

function checkTemplate(
  c: Checked,
  where: string,
  place: Place,
  template: JsonValue,
  scopes: readonly PlaceholderScope[],
  nodeSettings: Record<string, NodeSetting>,
): void {
  let found: ReturnType<typeof placeholdersOf>;
  try {
    found = placeholdersOf(template);
  } catch (e) {
    if (e instanceof TemplateError) fail(where, e.message);
    throw e;
  }
  for (const p of found) {
    const name = `{${p.scope}.${p.key}}`;
    if (!scopes.includes(p.scope)) fail(where, `${name} cannot be used here`);
    if (p.scope === 'settings') {
      if (!Object.hasOwn(c.doc.integration.settings, p.key)) {
        fail(where, `${name} names no integration setting`);
      }
      if (c.secrets.has(p.key) && !SECRET_PLACES.includes(place)) {
        fail(where, `${name} is a secret: use it in auth, a header, a query parameter or the body`);
      }
      if (c.secretUrls.has(p.key) && place !== 'url') {
        fail(where, `${name} is a secret url: it may only start the request url`);
      }
    }
    if (p.scope === 'node' && !Object.hasOwn(nodeSettings, p.key)) {
      fail(where, `${name} names no setting of this node`);
    }
  }
}

function checkRequest(
  c: Checked,
  where: string,
  r: DeclarativeRequest,
  scopes: readonly PlaceholderScope[],
  nodeSettings: Record<string, NodeSetting>,
): void {
  for (const [place, template, at] of templatesOf(r)) {
    checkTemplate(c, `${where}.${at}`, place, template, scopes, nodeSettings);
  }
  const [base, next] = parseTemplate(r.url);
  if (base === undefined || typeof base === 'string' || base.scope !== 'settings') {
    fail(`${where}.url`, 'must start with a url setting, such as {settings.url}');
  }
  const later = parseTemplate(r.url).slice(1);
  if (
    later.some((p) => typeof p !== 'string' && p.scope === 'settings' && c.secretUrls.has(p.key))
  ) {
    fail(`${where}.url`, 'a secret url may only start the request url');
  }
  if (c.secretUrls.has(base.key)) {
    // Nothing may be added to the secret path: only a query, so no value can climb out of it.
    if (next !== undefined && (typeof next !== 'string' || !next.startsWith('?'))) {
      fail(`${where}.url`, 'a secret url may be followed only by a query ("?…")');
    }
    if (later.some((p) => typeof p === 'string' && p.includes('#'))) {
      fail(`${where}.url`, 'a request url has no #fragment');
    }
    return;
  }
  if (!c.urls.has(base.key)) fail(`${where}.url`, `{settings.${base.key}} is not a url setting`);
  if (next !== undefined && (typeof next !== 'string' || !/^[/?]/.test(next))) {
    fail(`${where}.url`, `the url setting must be followed by "/" or "?"`);
  }
}

function checkNode(c: Checked, n: DeclarativeNode, at: string): void {
  const own = n.settings ?? {};
  const scopes: PlaceholderScope[] = ['settings', 'node', 'file', 'job'];
  checkRequest(c, `${at}.request`, n.request, scopes, own);
  if (n.message !== undefined) {
    checkTemplate(c, `${at}.message`, 'message', n.message, [...scopes, 'response'], own);
  }
  const ids = (n.outputs ?? []).map((o) => o.id);
  if (new Set(ids).size !== ids.length) fail(`${at}.outputs`, 'output ids must differ');
  if ((n.outputs === undefined) !== (n.output === undefined)) {
    fail(at, 'outputs and output come together: the outputs, and which field picks one');
  }
  if (n.output !== undefined) {
    for (const target of [...Object.values(n.output.cases), n.output.otherwise]) {
      if (target !== undefined && !ids.includes(target)) {
        fail(`${at}.output`, `${target} is not one of the outputs`);
      }
    }
  }
  for (const [k, s] of Object.entries(own)) {
    if (s.type === 'enum' && s.default !== undefined && !s.values.includes(s.default)) {
      fail(`${at}.settings.${k}`, 'the default is not one of the values');
    }
  }
}

/** Parses and checks a document; throws a TypeError naming the first thing that is wrong. */
export function checkDeclarative(doc: unknown): DeclarativePluginDocument {
  const parsed = DeclarativePluginSchema.safeParse(doc);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    fail(issue?.path.join('.') || 'document', issue?.message ?? 'invalid');
  }
  const d = parsed.data;
  const settings = Object.entries(d.integration.settings);
  const c: Checked = {
    doc: d,
    secrets: new Set(settings.filter(([, s]) => s.type === 'secret').map(([k]) => k)),
    urls: new Set(settings.filter(([, s]) => s.type === 'url').map(([k]) => k)),
    secretUrls: new Set(settings.filter(([, s]) => s.type === 'secretUrl').map(([k]) => k)),
  };
  checkRequest(c, 'integration.test.request', d.integration.test.request, ['settings'], {});
  if (d.integration.test.message !== undefined) {
    checkTemplate(
      c,
      'integration.test.message',
      'message',
      d.integration.test.message,
      ['settings', 'response'],
      {},
    );
  }
  const ids = d.nodes.map((n) => n.id);
  if (new Set(ids).size !== ids.length) fail('nodes', 'node ids must differ');
  for (const [i, n] of d.nodes.entries()) checkNode(c, n, `nodes.${i}`);
  return d;
}

/**
 * Where the plugin may connect: the url settings its requests start with, in order. A secret url
 * is one of them too: the fetch policy takes only its origin (fetch-proxy.ts).
 */
function originsOf(d: DeclarativePluginDocument): string[] {
  const out = new Set<string>();
  for (const r of [d.integration.test.request, ...d.nodes.map((n) => n.request)]) {
    const [base] = parseTemplate(r.url);
    if (base !== undefined && typeof base !== 'string') out.add(`$settings.${base.key}`);
  }
  return [...out];
}

/** Whether the answer is read at all: a message or mapping that names it. Else nothing is kept. */
function needsAnswer(message: string | undefined, mapped: boolean): boolean {
  if (mapped) return true;
  return message !== undefined && placeholdersOf(message).some((p) => p.scope === 'response');
}

type Sent =
  | { ok: true; status: number; body: JsonValue }
  | { ok: false; kind: 'unreachable' | 'status' | 'local'; status: number | null; message: string };

/** The `secretUrl` settings of a document. */
function secretUrlsOf(d: DeclarativePluginDocument): Set<string> {
  const entries = Object.entries(d.integration.settings);
  return new Set(entries.filter(([, s]) => s.type === 'secretUrl').map(([k]) => k));
}

/**
 * The request url with its query. One that starts with a secret url is put together as text,
 * never parsed and written again (see `renderSecretUrl`); any other is built as a URL.
 */
function requestUrl(r: DeclarativeRequest, values: TemplateValues, secretBase: boolean): string {
  const query: [string, string][] = [];
  for (const [name, template] of Object.entries(r.query ?? {})) {
    const value = renderText(template, values);
    if (value !== '') query.push([name, value]);
  }
  if (secretBase) {
    const out = renderSecretUrl(r.url, values, query);
    // Only to check it is a url; what is sent is `out` as it is.
    new URL(out);
    return out;
  }
  const target = new URL(renderUrl(r.url, values));
  for (const [name, value] of query) target.searchParams.append(name, value);
  return target.href;
}

/** Sends one request through `ctx.fetch`; values only ever reach it as data. */
async function send(
  ctx: PluginContext,
  r: DeclarativeRequest,
  values: TemplateValues,
  readAnswer: boolean,
  service: string,
  secretUrls: ReadonlySet<string>,
): Promise<Sent> {
  const [base] = parseTemplate(r.url);
  if (base !== undefined && typeof base !== 'string' && !allSet(`{settings.${base.key}}`, values)) {
    return {
      ok: false,
      kind: 'local',
      status: null,
      message: `${service}: the address is not set`,
    };
  }
  const secretBase = base !== undefined && typeof base !== 'string' && secretUrls.has(base.key);
  let href: string;
  try {
    href = requestUrl(r, values, secretBase);
  } catch (e) {
    const why = e instanceof TemplateError ? e.message : 'the address is not a url';
    return { ok: false, kind: 'local', status: null, message: `${service}: ${why}` };
  }
  const headers: Record<string, string> = {};
  for (const [name, template] of Object.entries(r.headers ?? {})) {
    const value = renderText(template, values);
    if (/[\r\n\0]/.test(value)) {
      return {
        ok: false,
        kind: 'local',
        status: null,
        message: `${service}: the ${name} header would hold a line break`,
      };
    }
    if (value !== '') headers[name] = value;
  }
  const input: PluginFetchInput = {
    url: href,
    method: r.method,
    headers,
    accept: readAnswer ? 'text' : 'none',
    ...(r.timeoutMs !== undefined ? { timeoutMs: r.timeoutMs } : {}),
  };
  if (r.json !== undefined) input.body = renderJson(r.json, values);
  if (r.text !== undefined) {
    input.body = renderText(r.text, values);
    if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
      headers['content-type'] = 'text/plain; charset=utf-8';
    }
  }
  const auth = authOf(r, values);
  if (auth !== undefined) input.auth = auth;
  let status: number;
  let raw: JsonValue;
  try {
    const res = await ctx.fetch(input);
    status = res.status;
    raw = res.body;
  } catch (e) {
    const kind = fetchErrorKind(e);
    if (kind === null) throw e;
    const why = e instanceof Error ? e.message : kind;
    return { ok: false, kind: 'unreachable', status: null, message: `${service}: ${why}` };
  }
  const success = r.success ?? [];
  const ok = success.length > 0 ? success.includes(status) : status >= 200 && status < 300;
  if (!ok) {
    return { ok: false, kind: 'status', status, message: `${service} answered HTTP ${status}` };
  }
  return { ok: true, status, body: parseAnswer(raw) };
}

/** The answer as JSON when it is JSON, else the text itself (whose fields are all missing). */
function parseAnswer(raw: JsonValue): JsonValue {
  if (typeof raw !== 'string' || raw === '') return raw;
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw;
  }
}

/** The structured auth, rendered; left out when a value it names is not set. */
function authOf(r: DeclarativeRequest, values: TemplateValues): PluginFetchInput['auth'] {
  const a = r.auth;
  if (a === undefined) return undefined;
  const set = (...t: string[]) => t.every((x) => allSet(x, values));
  const text = (t: string) => renderText(t, values);
  if ('bearer' in a) return set(a.bearer) ? { bearer: text(a.bearer) } : undefined;
  if ('basic' in a) {
    const { username, password } = a.basic;
    return set(username, password)
      ? { basic: { username: text(username), password: text(password) } }
      : undefined;
  }
  if ('header' in a) {
    return set(a.header.value)
      ? { header: { name: a.header.name, value: text(a.header.value) } }
      : undefined;
  }
  return set(a.query.value)
    ? { query: { name: a.query.name, value: text(a.query.value) } }
    : undefined;
}

function parent(path: string): string {
  const at = path.lastIndexOf('/');
  return at <= 0 ? '/' : path.slice(0, at);
}

/** What a finish step's templates can name, from its run context. */
export function runValues(
  ctx: FinishRunContext,
  nodeSettings: Record<string, unknown>,
): TemplateValues {
  const remote = ctx.plugin.paths.toRemote(ctx.newPath);
  return {
    settings: ctx.plugin.settings,
    node: nodeSettings,
    file: {
      path: ctx.newPath,
      name: ctx.newPath.slice(ctx.newPath.lastIndexOf('/') + 1),
      folder: parent(ctx.newPath),
      originalPath: ctx.originalPath,
      remotePath: remote,
      remoteFolder: parent(remote),
      beforeBytes: ctx.beforeBytes,
      afterBytes: ctx.afterBytes,
    },
    job: {
      id: ctx.plugin.job?.id ?? '',
      url: ctx.jobUrl ?? '',
      workflow: ctx.workflowName,
      outcome: ctx.outcome,
      problems: ctx.problemsSoFar,
    },
  };
}

function outputFor(n: DeclarativeNode, body: JsonValue): string | undefined {
  if (n.output === undefined) return undefined;
  const value = fieldAt(body, n.output.field);
  const text = value === undefined ? undefined : asText(value);
  if (text !== undefined && Object.hasOwn(n.output.cases, text)) return n.output.cases[text];
  return n.output.otherwise ?? n.outputs?.[0]?.id;
}

function migrationOf(m: NonNullable<DeclarativeNode['migrations']>[number]): NodeMigration {
  return {
    from: m.from,
    to: m.to,
    risk: m.risk,
    note: m.note,
    migrate(settings) {
      const out: Record<string, JsonValue> =
        settings !== null && typeof settings === 'object' && !Array.isArray(settings)
          ? { ...settings }
          : {};
      for (const [from, to] of Object.entries(m.rename ?? {})) {
        if (!Object.hasOwn(out, from)) continue;
        out[to] = out[from] as JsonValue;
        delete out[from];
      }
      for (const key of m.remove ?? []) delete out[key];
      for (const [key, value] of Object.entries(m.set ?? {})) out[key] = value;
      return out;
    },
  };
}

function nodeOf(d: DeclarativePluginDocument, n: DeclarativeNode): AnyNodeDefinition {
  const service = d.integration.title;
  const readAnswer = needsAnswer(n.message, n.output !== undefined);
  const secretUrls = secretUrlsOf(d);
  return {
    type: `${d.name}:${n.id}`,
    version: n.version,
    kind: 'finish',
    finishPhase: n.phase,
    title: n.title,
    description: n.description,
    icon: n.icon,
    inputs: [{ id: 'file', label: 'File', type: 'file' }],
    outputs: (n.outputs ?? []).map((o) => ({ id: o.id, label: o.label, type: 'file' as const })),
    settings: objectOf(n.settings ?? {}),
    migrations: (n.migrations ?? []).map(migrationOf),
    async finish() {
      return {
        actions: [{ kind: 'plugin', description: n.title, required: n.required }],
        reason: `${n.title} after the write`,
      };
    },
    async run(ctx: FinishRunContext, settings: Record<string, unknown>): Promise<FinishRunResult> {
      const values = runValues(ctx, settings);
      const sent = await send(ctx.plugin, n.request, values, readAnswer, service, secretUrls);
      if (!sent.ok) {
        const retryable =
          sent.kind === 'unreachable' ||
          (sent.status !== null && (sent.status >= 500 || sent.status === 429));
        return { ok: false, message: sent.message, retryable };
      }
      const message =
        n.message === undefined
          ? `${service}: done`
          : renderText(n.message, { ...values, response: sent.body });
      const output = outputFor(n, sent.body);
      return output === undefined ? { ok: true, message } : { ok: true, message, output };
    },
  } satisfies AnyNodeDefinition;
}

function integrationOf(d: DeclarativePluginDocument): AnyIntegration {
  const t = d.integration.test;
  const readAnswer = needsAnswer(t.message, t.version !== undefined);
  return {
    id: d.integration.id ?? d.name,
    title: d.integration.title,
    settings: objectOf(d.integration.settings),
    allowedOrigins: originsOf(d),
    ...(d.integration.discovery !== undefined
      ? { discovery: d.integration.discovery as AnyIntegration['discovery'] }
      : {}),
    async test(ctx: PluginContext): Promise<IntegrationTestOk | IntegrationTestFail> {
      const values: TemplateValues = { settings: ctx.settings, node: {}, file: {}, job: {} };
      const sent = await send(
        ctx,
        t.request,
        values,
        readAnswer,
        d.integration.title,
        secretUrlsOf(d),
      );
      if (!sent.ok) {
        const kind =
          sent.kind === 'unreachable'
            ? 'unreachable'
            : sent.status === 401 || sent.status === 403
              ? 'unauthorized'
              : 'other';
        return { ok: false, kind, message: sent.message };
      }
      const answered = { ...values, response: sent.body };
      const message =
        t.message === undefined
          ? `Connected to ${d.integration.title}`
          : renderText(t.message, answered);
      const version = t.version === undefined ? '' : asText(fieldAt(sent.body, t.version));
      return version === '' ? { ok: true, message } : { ok: true, message, version };
    },
  };
}

/**
 * Turns a declarative plugin document (parsed JSON) into a plugin. Throws a TypeError naming what
 * is wrong; the host refuses to start such a document, as it refuses a bundle that throws.
 */
export function declarativePlugin(doc: unknown): TranscodaPlugin {
  const d = checkDeclarative(doc);
  // Its manifest says `declarative: true`; the host still decides by the bytes, never by this.
  return markDeclarative(
    definePlugin({
      name: d.name,
      version: d.version,
      sdk: d.sdk,
      ...(d.icon !== undefined ? { icon: d.icon } : {}),
      integration: integrationOf(d),
      nodes: d.nodes.map((n) => nodeOf(d, n)),
    }),
  );
}

/**
 * True when a bundle's text is a declarative document rather than JavaScript: its first
 * character that is not white space is `{`. The host never imports such a file.
 */
export function isDeclarativeText(text: string): boolean {
  return text.trimStart().startsWith('{');
}
