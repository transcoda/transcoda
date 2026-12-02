import { readFileSync } from 'node:fs';
import { PluginManifestSchema } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { declarativePlugin, isDeclarativeText } from './declarative.ts';
import type { FinishRunContext } from './engine.ts';
import { integrationMetadata, secretPaths } from './integration.ts';
import { nodeMetadata } from './node.ts';
import { definePlugin, pluginManifest } from './plugin.ts';
import {
  fakeHookContext,
  fakePluginContext,
  runFinishRun,
  runTest,
  type ScriptedResponse,
} from './testing.ts';

const EXAMPLE = new URL('../../../examples/plugins/larchlight.plugin.json', import.meta.url);
const exampleText = readFileSync(EXAMPLE, 'utf8');
const example = () => JSON.parse(exampleText) as Record<string, unknown>;
const plugin = declarativePlugin(example());
const SETTINGS = { url: 'http://larchlight:7070', apiKey: 'K-123456', mappings: [] };

function node(id: string) {
  const n = plugin.nodes.find((x) => x.type === `larchlight:${id}`);
  if (!n) throw new Error(id);
  return n;
}

function runCtx(
  responses: ScriptedResponse[],
  over: Partial<FinishRunContext> = {},
  settings: Record<string, unknown> = SETTINGS,
) {
  const p = fakePluginContext({
    settings: settings as never,
    responses,
    mappings: [{ local: '/media', remote: '/srv/library' }],
  });
  const ctx: FinishRunContext = {
    ...fakeHookContext({ plugin: p }),
    originalPath: '/media/Show/old.mkv',
    newPath: '/media/Show/Example Show S01E01.mkv',
    replacedTo: 'recycle',
    beforeBytes: 200,
    afterBytes: 100,
    outcome: 'replaced',
    containerChanged: false,
    problemsSoFar: [],
    jobUrl: null,
    workflowName: 'Shrink',
    ...over,
  };
  return { ctx, p };
}

/** A copy of the example with one node's request changed. */
function withRequest(change: Record<string, unknown>, at = 1): Record<string, unknown> {
  const d = example();
  const nodes = d.nodes as Record<string, unknown>[];
  const n = nodes[at] as Record<string, unknown>;
  n.request = { ...(n.request as object), ...change };
  return d;
}

describe('declarativePlugin, the worked example', () => {
  it('claims declarative in its manifest; a code plugin never does', () => {
    expect(pluginManifest(plugin).declarative).toBe(true);
    // The same plugin rebuilt by hand (what a JavaScript bundle could export) makes no claim.
    const copy = definePlugin({ ...plugin });
    expect(pluginManifest(copy)).not.toHaveProperty('declarative');
    expect(PluginManifestSchema.parse(pluginManifest(plugin)).declarative).toBe(true);
    // How a core that predates a manifest key reads it: dropped, not refused.
    const later = PluginManifestSchema.parse({ ...pluginManifest(plugin), laterKey: true });
    expect(later).not.toHaveProperty('laterKey');
  });

  it('is an ordinary plugin: manifest, network, secrets, migrations', () => {
    const m = pluginManifest(plugin);
    expect(m).toMatchObject({
      name: 'larchlight',
      nodes: ['larchlight:rescan', 'larchlight:notice'],
      integration: 'larchlight',
      network: [{ setting: 'url', label: 'Larchlight URL' }],
      nodeVersions: [
        { type: 'larchlight:rescan', version: 1, migrations: [] },
        { type: 'larchlight:notice', version: 2, migrations: [{ from: 1, to: 2, risk: 'safe' }] },
      ],
    });
    expect(plugin.integration?.allowedOrigins).toEqual(['$settings.url']);
    const meta = integrationMetadata(plugin.integration as never);
    expect(secretPaths(meta.settingsSchema)).toEqual(['apiKey']);
    expect(nodeMetadata(node('rescan'))).toMatchObject({
      kind: 'finish',
      finishPhase: 'library-manager',
      outputs: [
        { id: 'listed', label: 'Listed', type: 'file' },
        { id: 'missing', label: 'Not listed', type: 'file' },
      ],
      hooks: ['finish', 'run'],
    });
  });

  it('is recognised by its first character', () => {
    expect(isDeclarativeText(`\n  ${exampleText}`)).toBe(true);
    expect(isDeclarativeText('export default {}')).toBe(false);
  });

  it('Check connection: sends the test request and reads the version', async () => {
    const p = fakePluginContext({
      settings: SETTINGS,
      responses: [
        {
          match: { url: 'http://larchlight:7070/api/v1/system/status' },
          body: '{"version":"4.2.0"}',
        },
      ],
    });
    expect(await runTest(plugin.integration as never, p)).toEqual({
      ok: true,
      message: 'Connected to Larchlight 4.2.0',
      version: '4.2.0',
    });
    expect(p.calls[0]).toMatchObject({ method: 'GET', headers: { 'X-Api-Key': 'K-123456' } });
  });

  it('Check connection: 401 is unauthorized, a fetch failure unreachable', async () => {
    const denied = fakePluginContext({
      settings: SETTINGS,
      responses: [{ match: { url: /status$/ }, status: 401 }],
    });
    expect(await runTest(plugin.integration as never, denied)).toEqual({
      ok: false,
      kind: 'unauthorized',
      message: 'Larchlight answered HTTP 401',
    });
    const down = fakePluginContext({ settings: SETTINGS, responses: [] });
    expect(await runTest(plugin.integration as never, down)).toMatchObject({
      ok: false,
      kind: 'unreachable',
    });
  });

  it('rescan: maps the file, sends JSON and picks the output from the answer', async () => {
    const { ctx, p } = runCtx([
      {
        match: { url: 'http://larchlight:7070/api/v1/rescan', method: 'POST' },
        body: '{"matched":true,"title":"Example Show"}',
      },
    ]);
    expect(await runFinishRun(node('rescan'), ctx, {})).toEqual({
      ok: true,
      message: 'Larchlight rescanned Example Show S01E01.mkv: Example Show',
      output: 'listed',
    });
    expect(p.calls[0]).toMatchObject({
      accept: 'text',
      body: { folder: '/srv/library/Show', file: 'Example Show S01E01.mkv' },
    });
    const missing = runCtx([{ match: { url: /rescan$/ }, body: '{"matched":false}' }]);
    expect(await runFinishRun(node('rescan'), missing.ctx, {})).toMatchObject({
      output: 'missing',
    });
    const notJson = runCtx([{ match: { url: /rescan$/ }, body: '<html>ok</html>' }]);
    expect(await runFinishRun(node('rescan'), notJson.ctx, {})).toMatchObject({
      ok: true,
      output: 'missing',
    });
  });

  it('notice: node settings, typed JSON values, structured auth, its own success statuses', async () => {
    const { ctx, p } = runCtx([{ match: { url: /notices$/ }, status: 204 }], {
      problemsSoFar: ['subtitle kept'],
      jobUrl: 'http://transcoda/jobs/7',
    });
    expect(await runFinishRun(node('notice'), ctx, { priority: 'high' })).toEqual({
      ok: true,
      message: 'Notice posted',
    });
    expect(p.calls[0]).toEqual({
      url: 'http://larchlight:7070/api/v1/notices',
      method: 'POST',
      headers: {},
      accept: 'none',
      auth: { header: { name: 'X-Api-Key', value: 'K-123456' } },
      body: {
        priority: 'high',
        text: 'Example Show S01E01.mkv is done (replaced) in Shrink',
        bytes: { before: 200, after: 100 },
        problems: ['subtitle kept'],
        link: 'http://transcoda/jobs/7',
      },
    });
  });

  it('a failing answer fails the step, retryable for 5xx and 429 only', async () => {
    for (const [status, retryable] of [
      [500, true],
      [429, true],
      [404, false],
      [200, false],
    ] as const) {
      const { ctx } = runCtx([{ match: { url: /notices$/ }, status }]);
      const result = await runFinishRun(node('notice'), ctx, {});
      if (status === 200) expect(result.ok).toBe(true);
      else
        expect(result).toEqual({
          ok: false,
          message: `Larchlight answered HTTP ${status}`,
          retryable,
        });
    }
  });

  it('an unset address or a dot-segment value fails before anything is sent', async () => {
    const { ctx, p } = runCtx([], {}, { apiKey: 'K-123456' });
    expect(await runFinishRun(node('notice'), ctx, {})).toEqual({
      ok: false,
      message: 'Larchlight: the address is not set',
      retryable: false,
    });
    const doc = withRequest({ url: '{settings.url}/api/{file.name}' });
    const dotted = declarativePlugin(doc).nodes[1];
    const run = runCtx([], { newPath: '/media/..' });
    expect(await runFinishRun(dotted as never, run.ctx, {})).toMatchObject({ ok: false });
    expect(p.calls).toEqual([]);
    expect(run.p.calls).toEqual([]);
  });

  it('a media value with a line break never becomes a header', async () => {
    const doc = withRequest({ headers: { 'X-File': '{file.name}' } });
    const n = declarativePlugin(doc).nodes[1];
    const { ctx, p } = runCtx([], { newPath: '/media/a\r\nX-Admin: 1.mkv' });
    expect(await runFinishRun(n as never, ctx, {})).toMatchObject({
      ok: false,
      message: 'Larchlight: the X-File header would hold a line break',
    });
    expect(p.calls).toEqual([]);
  });

  it('query values are form-encoded and empty ones left out; an optional secret drops its auth', async () => {
    const d = withRequest({
      query: { file: '{file.name}', none: '{node.missing}' },
      auth: { bearer: '{settings.token}' },
      json: undefined,
    });
    (d.integration as { settings: Record<string, unknown> }).settings.token = {
      type: 'secret',
      description: 'Token',
      optional: true,
    };
    const nodes = d.nodes as Record<string, unknown>[];
    (nodes[1] as Record<string, unknown>).settings = {
      missing: { type: 'string', description: 'Missing', optional: true },
    };
    const n = declarativePlugin(d).nodes[1];
    const { ctx, p } = runCtx([{ match: { url: /notices/ }, status: 200 }], {
      newPath: '/media/a&b=c d.mkv',
    });
    await runFinishRun(n as never, ctx, {});
    expect(p.calls[0]?.url).toBe('http://larchlight:7070/api/v1/notices?file=a%26b%3Dc+d.mkv');
    expect(p.calls[0]?.auth).toBeUndefined();
  });

  it('migrates node settings declaratively', () => {
    const step = node('notice').migrations?.[0];
    expect(step?.migrate({ level: 'low', other: 1 })).toEqual({ priority: 'low', other: 1 });
    expect(step?.migrate({})).toEqual({});
  });
});

describe('declarativePlugin, refusals', () => {
  const refused = (d: unknown) => expect(() => declarativePlugin(d));

  it('refuses unknown keys and formats', () => {
    refused({ ...example(), script: 'x' }).toThrow(/declarative plugin/);
    refused({ ...example(), transcoda: 'declarative/2' }).toThrow(/transcoda/);
  });

  it('refuses expressions anywhere a template sits', () => {
    refused(withRequest({ json: { a: '{settings.apiKey.length}' } })).toThrow(/not a placeholder/);
    refused(withRequest({ json: undefined, text: 'size {file.afterBytes * 2}' })).toThrow(
      /no expressions/,
    );
    refused(withRequest({ headers: { 'X-A': '{{node.priority}}' } })).toThrow(/not a placeholder/);
  });

  it('a url starts with a url setting and nothing else', () => {
    refused(withRequest({ url: 'http://elsewhere.example/api' })).toThrow(/url setting/);
    refused(withRequest({ url: '{settings.apiKey}/x' })).toThrow(/secret|url setting/);
    refused(withRequest({ url: '{settings.url}{file.path}' })).toThrow(/followed by/);
    refused(withRequest({ url: '{file.path}' })).toThrow(/url setting/);
  });

  it('a secret goes only into auth, headers, query or body, never the url or a message', () => {
    refused(withRequest({ url: '{settings.url}/k/{settings.apiKey}' })).toThrow(/is a secret/);
    const d = example();
    (d.nodes as Record<string, unknown>[])[1] = {
      ...(d.nodes as Record<string, unknown>[])[1],
      message: 'sent with {settings.apiKey}',
    };
    refused(d).toThrow(/is a secret/);
  });

  it('names must exist, response values only in messages, the test only settings', () => {
    refused(withRequest({ json: { a: '{settings.nope}' } })).toThrow(
      /names no integration setting/,
    );
    refused(withRequest({ json: { a: '{node.nope}' } })).toThrow(/names no setting of this node/);
    refused(withRequest({ json: { a: '{response.x}' } })).toThrow(/cannot be used here/);
    const d = example();
    const test = (d.integration as { test: { request: Record<string, unknown> } }).test;
    test.request.json = { f: '{file.path}' };
    refused(d).toThrow(/cannot be used here/);
  });

  it('outputs and their mapping come together and must agree', () => {
    const d = example();
    const rescan = (d.nodes as Record<string, unknown>[])[0] as Record<string, unknown>;
    rescan.output = { field: 'matched', cases: { true: 'elsewhere' } };
    refused(d).toThrow(/not one of the outputs/);
    delete rescan.output;
    refused(d).toThrow(/come together/);
  });

  it('node settings cannot hold secrets or urls', () => {
    const d = example();
    (d.nodes as Record<string, unknown>[])[1] = {
      ...(d.nodes as Record<string, unknown>[])[1],
      settings: { key: { type: 'secret', description: 'Key' } },
    };
    refused(d).toThrow(/declarative plugin/);
  });
});
