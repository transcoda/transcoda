// A secret webhook url (`secretUrl`, SDK 1.12) in a declarative plugin: the example document
// examples/plugins/chirpline.plugin.json, and the rules that keep the secret part out of reach.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { declarativePlugin } from './declarative.ts';
import { renderSecretUrl, TemplateError, type TemplateValues } from './declarative-template.ts';
import type { FinishRunContext } from './engine.ts';
import {
  defineIntegration,
  integrationMetadata,
  secretPaths,
  secretUrl,
  secretUrlPaths,
} from './integration.ts';
import { pluginManifest } from './plugin.ts';
import {
  fakeHookContext,
  fakePluginContext,
  runFinishRun,
  runTest,
  type ScriptedResponse,
} from './testing.ts';

const EXAMPLE = new URL('../../../examples/plugins/chirpline.plugin.json', import.meta.url);
const example = () => JSON.parse(readFileSync(EXAMPLE, 'utf8')) as Record<string, unknown>;
const plugin = declarativePlugin(example());
const HOOK = 'https://chirpline.example.test/api/hooks/4417/s3cr3t-Token';

function post() {
  const n = plugin.nodes.find((x) => x.type === 'chirpline:post');
  if (!n) throw new Error('post');
  return n;
}

function runCtx(webhook: string, responses: ScriptedResponse[]) {
  const p = fakePluginContext({ settings: { webhook }, responses });
  const ctx: FinishRunContext = {
    ...fakeHookContext({ plugin: p }),
    originalPath: '/media/a.mkv',
    newPath: '/media/Example Film (1931).mkv',
    replacedTo: 'recycle',
    beforeBytes: 2,
    afterBytes: 1,
    outcome: 'replaced',
    containerChanged: false,
    problemsSoFar: [],
    jobUrl: null,
    workflowName: 'Shrink',
  };
  return { ctx, p };
}

/** A copy of the example with the post step's request changed. */
function withRequest(change: Record<string, unknown>): Record<string, unknown> {
  const d = example();
  const n = (d.nodes as Record<string, unknown>[])[0] as Record<string, unknown>;
  n.request = { ...(n.request as object), ...change };
  return d;
}

/** A copy of the example with a plain url setting and an API key beside the webhook. */
function withOtherSettings(change: Record<string, unknown>): Record<string, unknown> {
  const d = withRequest(change);
  const settings = (d.integration as { settings: Record<string, unknown> }).settings;
  settings.url = { type: 'url', description: 'Server URL' };
  settings.apiKey = { type: 'secret', description: 'API key' };
  return d;
}

describe('secretUrl()', () => {
  const schema = z.object({ webhook: secretUrl() });

  it('is a secret, marked as a secret url, and normalized for the plugin', () => {
    const json = z.toJSONSchema(schema, { io: 'input' }) as never;
    expect(secretPaths(json)).toEqual(['webhook']);
    expect(secretUrlPaths(json)).toEqual(['webhook']);
    expect(schema.parse({ webhook: 'https://Chirpline.example.test:443/a b?x=1' })).toEqual({
      webhook: 'https://chirpline.example.test/a%20b?x=1',
    });
  });

  it('refuses anything but an http(s) url with a secret path or query', () => {
    for (const [value, why] of [
      ['ftp://chirpline.example.test/hooks/1', /https:\/\/ or http:\/\//],
      ['javascript:alert(1)//x', /https:\/\/ or http:\/\//],
      ['file:///etc/passwd', /https:\/\/ or http:\/\//],
      ['https://user:pw@chirpline.example.test/hooks/1', /user name or password/],
      ['https://chirpline.example.test@evil.example.test/hooks/1', /user name or password/],
      ['https://chirpline.example.test/hooks/1#frag', /fragment/],
      ['https://chirpline.example.test/', /no path or query/],
      ['not a url', /not a url/],
    ] as const) {
      const r = schema.safeParse({ webhook: value });
      expect(r.success, value).toBe(false);
      expect(r.error?.issues[0]?.message, value).toMatch(why);
    }
  });

  it('may be an allowedOrigins entry of a code plugin', () => {
    const i = defineIntegration({
      id: 'hook',
      title: 'Hook',
      settings: schema,
      allowedOrigins: ['$settings.webhook'],
      async test() {
        return { ok: true, message: 'ok' };
      },
    });
    expect(secretUrlPaths(integrationMetadata(i).settingsSchema)).toEqual(['webhook']);
  });
});

describe('declarative secretUrl, the worked example', () => {
  it('is a secret setting and the network entry, named by its label', () => {
    expect(pluginManifest(plugin).network).toEqual([{ setting: 'webhook', label: 'Webhook URL' }]);
    expect(plugin.integration?.allowedOrigins).toEqual(['$settings.webhook']);
    const meta = integrationMetadata(plugin.integration as never);
    expect(secretPaths(meta.settingsSchema)).toEqual(['webhook']);
    expect(secretUrlPaths(meta.settingsSchema)).toEqual(['webhook']);
  });

  it('Check connection: sends to the url exactly as the plugin holds it', async () => {
    const p = fakePluginContext({
      settings: { webhook: HOOK },
      responses: [{ match: { url: HOOK }, body: '{"channel":"general"}' }],
    });
    expect(await runTest(plugin.integration as never, p)).toEqual({
      ok: true,
      message: 'Connected to the Chirpline channel general',
    });
  });

  it('adds only a query, joined to the url query, its values encoded', async () => {
    const { ctx, p } = runCtx(`${HOOK}?token=q-1`, [{ match: { url: /^https:/ }, status: 204 }]);
    const result = await runFinishRun(post(), ctx, { thread: 'a&b=c#d/../e' });
    expect(result).toEqual({ ok: true, message: 'Posted to Chirpline' });
    expect(p.calls[0]).toMatchObject({
      method: 'POST',
      url: `${HOOK}?token=q-1&wait=true&thread_id=a%26b%3Dc%23d%2F..%2Fe`,
      body: { content: 'Example Film (1931).mkv is done (replaced) in Shrink' },
    });
  });

  it('never puts the url in its messages', async () => {
    const { ctx } = runCtx(HOOK, [{ match: { url: /^https:/ }, status: 500 }]);
    const result = await runFinishRun(post(), ctx, {});
    expect(result).toEqual({ ok: false, message: 'Chirpline answered HTTP 500', retryable: true });
    const unset = runCtx('', []);
    expect(await runFinishRun(post(), unset.ctx, {})).toEqual({
      ok: false,
      message: 'Chirpline: the address is not set',
      retryable: false,
    });
  });
});

describe('declarative secretUrl, refusals', () => {
  const refused = (d: unknown) => expect(() => declarativePlugin(d));

  it('may be followed only by a query: no path, so nothing climbs out of the secret path', () => {
    refused(withRequest({ url: '{settings.webhook}/messages' })).toThrow(/only by a query/);
    refused(withRequest({ url: '{settings.webhook}/../admin' })).toThrow(/only by a query/);
    refused(withRequest({ url: '{settings.webhook}{node.thread}' })).toThrow(/only by a query/);
    refused(withRequest({ url: '{settings.webhook}?a=1#x' })).toThrow(/fragment/);
  });

  it('may only start the request url', () => {
    refused(withOtherSettings({ url: '{settings.url}/send?to={settings.webhook}' })).toThrow(
      /secret url/,
    );
    refused(withOtherSettings({ url: '{settings.url}/{settings.webhook}' })).toThrow(/secret url/);
    refused(withRequest({ headers: { 'X-Hook': '{settings.webhook}' } })).toThrow(/secret url/);
    refused(withRequest({ query: { u: '{settings.webhook}' } })).toThrow(/secret url/);
    refused(withRequest({ json: { u: '{settings.webhook}' } })).toThrow(/secret url/);
    refused(withRequest({ auth: { bearer: '{settings.webhook}' } })).toThrow(/secret url/);
    const d = example();
    ((d.nodes as Record<string, unknown>[])[0] as Record<string, unknown>).message =
      'posted to {settings.webhook}';
    refused(d).toThrow(/secret url/);
  });

  it('a secret is still no url, and a url setting is no secret url', () => {
    refused(withOtherSettings({ url: '{settings.apiKey}?x=1' })).toThrow(/secret|url setting/);
    const ok = declarativePlugin(
      withOtherSettings({ url: '{settings.url}/hook', query: { k: '{settings.apiKey}' } }),
    );
    expect(ok.integration?.allowedOrigins).toEqual(['$settings.webhook', '$settings.url']);
  });

  it('cannot be a node setting', () => {
    const d = example();
    ((d.nodes as Record<string, unknown>[])[0] as Record<string, unknown>).settings = {
      hook: { type: 'secretUrl', description: 'Hook' },
    };
    refused(d).toThrow(/declarative plugin/);
  });
});

describe('renderSecretUrl', () => {
  const values = (webhook: string, node: Record<string, unknown> = {}): TemplateValues => ({
    settings: { webhook },
    node,
    file: {},
    job: {},
  });

  it('puts the url in as it is and joins the query', () => {
    expect(renderSecretUrl('{settings.webhook}', values(HOOK))).toBe(HOOK);
    expect(renderSecretUrl('{settings.webhook}?a=1', values(HOOK), [['b', 'x y']])).toBe(
      `${HOOK}?a=1&b=x+y`,
    );
    expect(renderSecretUrl('{settings.webhook}', values(`${HOOK}?t=1`), [['b', '2']])).toBe(
      `${HOOK}?t=1&b=2`,
    );
    expect(renderSecretUrl('{settings.webhook}?a=1', values(`${HOOK}?`))).toBe(`${HOOK}?a=1`);
  });

  it('encodes values, so a value never adds a path, a parameter or a fragment', () => {
    const out = renderSecretUrl(
      '{settings.webhook}?t={node.t}',
      values(HOOK, { t: '../x&admin=1#f' }),
    );
    expect(out).toBe(`${HOOK}?t=..%2Fx%26admin%3D1%23f`);
    expect(new URL(out).pathname).toBe(new URL(HOOK).pathname);
  });

  it('refuses a path after the url', () => {
    expect(() => renderSecretUrl('{settings.webhook}/x', values(HOOK))).toThrow(TemplateError);
  });
});
