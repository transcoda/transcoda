// A declarative plugin (a JSON document) in the real host: read as data, run by the SDK's runner,
// with the same secret tokens and fetch channel as a code plugin.
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeHookContext } from '@transcoda/sdk/testing';
import { type HostMessage, PROTOCOL_VERSION } from '@transcoda/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hostPath } from '../plugins/testing/build.ts';
import { type HostHandle, spawnHost, startHost } from '../plugins/testing/spawn.ts';

const EXAMPLE = fileURLToPath(
  new URL('../../../../examples/plugins/larchlight.plugin.json', import.meta.url),
);
const CHIRPLINE = fileURLToPath(
  new URL('../../../../examples/plugins/chirpline.plugin.json', import.meta.url),
);
const SETTINGS = { url: 'http://larchlight:7070', apiKey: 'K-SECRET-42', mappings: [] };

// Long, distinctive parts of the secret webhook url, so a leak check cannot match other message
// text by chance; each is longer than the redactor's minimum, so each is redacted on its own too.
const HOOK_ID = 'HookId-2b6e0f9d71a4';
const HOOK_TOKEN = 'S3cr3tHookToken-c5a17e3f08d2';
const LEAK = new RegExp(`${HOOK_ID}|${HOOK_TOKEN}`);

const started: HostHandle[] = [];
afterEach(async () => {
  await Promise.all(started.splice(0).map((h) => h.stop()));
});

let dir = '';
beforeAll(async () => {
  // The real path: the sandbox's read grant names the file itself, not a link to it.
  dir = await realpath(await mkdtemp(join(tmpdir(), 'declarative-host-')));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Result = Extract<HostMessage, { type: 'result' }>;

const { log: _log, plugin: _plugin, ...jsonContext } = fakeHookContext();

describe('plugin host, declarative plugin', () => {
  it('announces the manifest of the document, never importing it', async () => {
    const h = await spawnHost({ hostPath: hostPath(), bundlePath: EXAMPLE, settings: SETTINGS });
    started.push(h);
    expect(h.ready.manifest).toMatchObject({
      name: 'larchlight',
      nodes: ['larchlight:rescan', 'larchlight:notice'],
      network: [{ setting: 'url', label: 'Larchlight URL' }],
    });
    expect(h.ready.integration).toMatchObject({ allowedOrigins: ['$settings.url'] });
    // Read as a document, so it says so; the server holds a stored claim to this.
    expect(h.ready.manifest.declarative).toBe(true);
  });

  it('a JavaScript bundle never reports itself declarative, whatever it exports', async () => {
    const code = join(dir, 'claims.js');
    await writeFile(
      code,
      'export default { name: "claims", version: "1.0.0", sdk: "^1", nodes: [], declarative: true };\n',
    );
    const h = await spawnHost({ hostPath: hostPath(), bundlePath: code, settings: {} });
    started.push(h);
    expect(h.ready.manifest.name).toBe('claims');
    expect(h.ready.manifest).not.toHaveProperty('declarative');
  });

  it('runs a step through the fetch channel with the secret as a token', async () => {
    const h = await spawnHost({ hostPath: hostPath(), bundlePath: EXAMPLE, settings: SETTINGS });
    started.push(h);
    h.send({
      v: PROTOCOL_VERSION,
      id: 'run-1',
      type: 'call',
      hook: 'run',
      nodeType: 'larchlight:notice',
      nodeVersion: 1,
      ctx: {
        ...jsonContext,
        originalPath: '/media/a.mkv',
        newPath: '/media/a.mkv',
        replacedTo: null,
        beforeBytes: 2,
        afterBytes: 1,
        outcome: 'replaced',
        containerChanged: false,
        problemsSoFar: [],
        jobUrl: null,
        workflowName: 'Shrink',
      },
      // Version 1 settings: the host migrates level to priority before the step runs.
      settings: { level: 'low' },
    });
    const fetch = await h.next('fetch');
    expect(JSON.stringify(fetch)).not.toContain('K-SECRET-42');
    expect(fetch.input).toMatchObject({
      url: 'http://larchlight:7070/api/v1/notices',
      method: 'POST',
      auth: { header: { name: 'X-Api-Key', value: '__TRANSCODA_SECRET__apiKey__raw__' } },
      body: { priority: 'low', text: 'a.mkv is done (replaced) in Shrink' },
    });
    h.send({
      v: PROTOCOL_VERSION,
      id: fetch.id,
      type: 'fetch-result',
      ok: true,
      response: { status: 204, headers: {}, body: null },
    });
    const result = (await h.next('result')) as Result;
    expect(result).toMatchObject({ id: 'run-1', ok: true, result: { ok: true } });
  });

  it('sends a secret webhook url only as its origin and a token', async () => {
    const hook = `https://chirpline.example.test/api/hooks/${HOOK_ID}/${HOOK_TOKEN}`;
    const h = await spawnHost({
      hostPath: hostPath(),
      bundlePath: CHIRPLINE,
      settings: { webhook: hook },
    });
    started.push(h);
    expect(h.ready.manifest).toMatchObject({
      network: [{ setting: 'webhook', label: 'Webhook URL' }],
    });
    h.send({
      v: PROTOCOL_VERSION,
      id: 'run-1',
      type: 'call',
      hook: 'run',
      nodeType: 'chirpline:post',
      nodeVersion: 1,
      ctx: {
        ...jsonContext,
        originalPath: '/media/a.mkv',
        newPath: '/media/a.mkv',
        replacedTo: null,
        beforeBytes: 2,
        afterBytes: 1,
        outcome: 'replaced',
        containerChanged: false,
        problemsSoFar: [],
        jobUrl: null,
        workflowName: 'Shrink',
      },
      settings: { thread: '42' },
    });
    const fetch = await h.next('fetch');
    expect(JSON.stringify(fetch)).not.toMatch(LEAK);
    expect(fetch.input).toMatchObject({
      url: 'https://chirpline.example.test/__TRANSCODA_SECRET__webhook__surl__?wait=true&thread_id=42',
      method: 'POST',
    });
    h.send({
      v: PROTOCOL_VERSION,
      id: fetch.id,
      type: 'fetch-result',
      ok: false,
      error: { kind: 'refused', message: `echoed ${hook}` },
    });
    const result = (await h.next('result')) as Result;
    expect(JSON.stringify(result)).not.toMatch(LEAK);
    expect(result).toMatchObject({ id: 'run-1', ok: true, result: { ok: false } });
  });

  it('tokenizes a candidate webhook url of Check connection as the plugin sees it', async () => {
    const h = await spawnHost({ hostPath: hostPath(), bundlePath: CHIRPLINE, settings: {} });
    started.push(h);
    h.send({
      v: PROTOCOL_VERSION,
      id: 'test-1',
      type: 'test',
      settings: {
        webhook: `https://Chirpline.example.test:443/api/hooks/${HOOK_ID}/${HOOK_TOKEN}`,
      },
    });
    const fetch = await h.next('fetch');
    expect(JSON.stringify(fetch)).not.toMatch(LEAK);
    expect(fetch.input).toMatchObject({
      url: 'https://chirpline.example.test/__TRANSCODA_SECRET__webhook__surl__',
    });
  });

  it('refuses a document that does not check, with the reason', async () => {
    const bad = join(dir, 'bad.plugin.json');
    await writeFile(bad, JSON.stringify({ transcoda: 'declarative/1', name: 'bad' }));
    const h = startHost({ hostPath: hostPath(), bundlePath: bad, settings: {} });
    started.push(h);
    expect(await h.next()).toMatchObject({
      type: 'fatal',
      reason: expect.stringMatching(/^could not load the declarative plugin: declarative plugin:/),
    });
    expect(await h.exited).toMatchObject({ code: 70 });
  });

  it('a file that only looks like JSON is never imported as code', async () => {
    const bad = join(dir, 'tricky.js');
    await writeFile(bad, '{ globalThis.ran = 1 }\nexport default {};\n');
    const h = startHost({ hostPath: hostPath(), bundlePath: bad, settings: {} });
    started.push(h);
    expect(await h.next()).toMatchObject({
      type: 'fatal',
      reason: expect.stringMatching(/^could not load the declarative plugin: .*JSON/),
    });
  });
});
