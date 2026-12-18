import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declarativePlugin, pluginManifest } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { findPlugin, findPluginSettings, updatePlugin } from '../../db/repos/plugins.ts';
import { files, install, key, serve, served, setup, signing, useTestCatalog } from './testing.ts';

useTestCatalog();

// A declarative plugin goes through the catalog like any bundle: the same checksum, signature,
// manifest comparison and blocklist, then the same host, which reads it as data.
const EXAMPLE = readFileSync(
  fileURLToPath(new URL('../../../../../examples/plugins/larchlight.plugin.json', import.meta.url)),
  'utf8',
);

function serveExample(): void {
  const manifest = pluginManifest(declarativePlugin(JSON.parse(EXAMPLE)));
  served.set(key('larchlight', '1.0.0'), {
    name: 'larchlight',
    version: '1.0.0',
    bundle: EXAMPLE,
    manifest,
  });
}

describe('a declarative plugin from a catalog', () => {
  it('installs from a signed catalog with its signature, and runs', async () => {
    signing.on = true;
    serveExample();
    const t = setup({ catalogKeys: signing.keys });
    await t.deps.plugins.start();
    const result = await install(t, 'larchlight', '1.0.0');
    if (!result.ok) throw new Error(result.reason);
    expect(result.plugin.provenance.signedBy).toBe('k1');
    expect(findPlugin(t.db, 'larchlight')?.signedBy).toBe('k1');
    expect(await files(t)).toContain('larchlight-1.0.0.js.sig');
    expect(t.deps.plugins.get('larchlight')).toMatchObject({ state: 'running' });
    expect(t.deps.nodes.get('larchlight:notice')?.unavailable?.()).toBeNull();
  });

  it('a document changed on disk does not start: the signature covers its bytes', async () => {
    signing.on = true;
    serveExample();
    const t = setup({ catalogKeys: signing.keys });
    await t.deps.plugins.start();
    const result = await install(t, 'larchlight', '1.0.0');
    if (!result.ok) throw new Error(result.reason);
    const dir = t.deps.config.pluginsDir;
    await writeFile(
      join(dir, 'larchlight-1.0.0.js'),
      EXAMPLE.replace('/api/v1/notices', '/api/v1/other'),
    );
    await t.deps.plugins.restart('larchlight');
    expect(t.deps.plugins.get('larchlight')).toMatchObject({
      state: 'stopped',
      stateReason: expect.stringMatching(/reinstall/),
    });
  });
});

// "No plugin code: requests only" (#492): shown only for a claim the catalog entry, the bytes and
// the host all confirm.
describe('the declarative claim', () => {
  it('a signed catalog install of a document claims it in the catalog and on the list', async () => {
    signing.on = true;
    serveExample();
    const t = setup({ catalogKeys: signing.keys });
    await t.deps.plugins.start();
    const catalog = await t.deps.plugins.catalog(true);
    const entry = catalog.catalogs[0]?.plugins.find((p) => p.name === 'larchlight');
    expect(entry?.versions[0]?.declarative).toBe(true);
    const result = await install(t, 'larchlight', '1.0.0');
    if (!result.ok) throw new Error(result.reason);
    expect(result.plugin).toMatchObject({ declarative: true, state: 'running' });
    expect(t.deps.plugins.list().find((p) => p.name === 'larchlight')?.declarative).toBe(true);
    expect(findPlugin(t.db, 'larchlight')?.manifest.declarative).toBe(true);
  });

  it('a code bundle claiming it is refused at install, even when the catalog agrees', async () => {
    const example = await serve('example');
    served.set(key('example', '0.1.0'), {
      ...example,
      manifest: { ...example.manifest, declarative: true },
    });
    const t = setup();
    await t.deps.plugins.start();
    const result = await install(t, 'example');
    expect(result).toEqual({
      ok: false,
      reason: 'the manifest says the plugin is declarative, but its bundle is JavaScript',
    });
    expect(findPlugin(t.db, 'example')).toBeNull();
    expect(await files(t)).toEqual([]);
  });

  it('a claim the catalog entry contradicts is refused, either way round', async () => {
    serveExample();
    const entry = served.get(key('larchlight', '1.0.0'));
    if (!entry) throw new Error('not served');
    entry.indexDeclarative = false;
    const t = setup();
    await t.deps.plugins.start();
    expect(await install(t, 'larchlight', '1.0.0')).toEqual({
      ok: false,
      reason: 'the manifest says the plugin is declarative, but the catalog entry does not',
    });
    const example = await serve('example');
    example.indexDeclarative = true;
    await t.deps.plugins.catalog(true);
    expect(await install(t, 'example')).toEqual({
      ok: false,
      reason: 'the catalog entry says the plugin is declarative, but its manifest does not',
    });
  });

  it('a catalog that does not say installs the document without the claim', async () => {
    serveExample();
    const entry = served.get(key('larchlight', '1.0.0'));
    if (!entry) throw new Error('not served');
    entry.indexDeclarative = null;
    const t = setup();
    await t.deps.plugins.start();
    const result = await install(t, 'larchlight', '1.0.0');
    if (!result.ok) throw new Error(result.reason);
    expect(result.plugin).toMatchObject({ declarative: false, state: 'running' });
    expect(findPlugin(t.db, 'larchlight')?.manifest).not.toHaveProperty('declarative');
  });

  it('a stored claim the bytes refute stops the plugin at start and is no longer shown', async () => {
    await serve('example');
    const first = setup();
    await first.deps.plugins.start();
    expect((await install(first, 'example')).ok).toBe(true);
    await first.deps.plugins.stop();
    // A row that says more than was ever checked (written by hand, or by a broken build).
    const row = findPlugin(first.db, 'example');
    if (!row) throw new Error('not installed');
    updatePlugin(
      first.db,
      'example',
      { manifest: { ...row.manifest, declarative: true } },
      new Date(),
    );
    const second = setup({ db: first.db, pluginsDir: first.deps.config.pluginsDir });
    await second.deps.plugins.start();
    expect(second.deps.plugins.get('example')).toMatchObject({
      state: 'stopped',
      stateReason: 'the manifest says the plugin is declarative, but its bundle is JavaScript',
      declarative: false,
    });
  });
});

const CHIRPLINE = readFileSync(
  fileURLToPath(new URL('../../../../../examples/plugins/chirpline.plugin.json', import.meta.url)),
  'utf8',
);

// Long, distinctive parts of the secret urls, so a leak check cannot match unrelated log text (a
// port, a timing, an id) by chance. Each is longer than the redactor's minimum, so each segment is
// also redacted on its own.
const HOOK_ID = 'HookId-5e8a2c71f04b';
const HOOK_TOKEN = 'S3cr3tHookToken-a8c41e5b97f0';
const CANDIDATE_TOKEN = 'C4ndid4teHookToken-93b07d6e2a15';
const BAD_TOKEN = 'RefusedHookToken-6f2d8b04c1e7';
const BAD_PASSWORD = 'HookPassw0rd-0d47e9a3b2c6';
const LEAK = new RegExp([HOOK_ID, HOOK_TOKEN, CANDIDATE_TOKEN].join('|'));
const BAD_LEAK = new RegExp([BAD_TOKEN, BAD_PASSWORD].join('|'));

describe('a declarative plugin with a secret webhook url', () => {
  it('stores it sealed, shows it only as set, and sends its path only to its own origin', async () => {
    const seen: Array<{ method: string; url: string }> = [];
    const target = createServer((req, res) => {
      seen.push({ method: req.method ?? '', url: req.url ?? '' });
      res.setHeader('content-type', 'application/json').end('{"channel":"general"}');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
    const hook = `${origin}/api/hooks/${HOOK_ID}/${HOOK_TOKEN}`;
    const candidate = `${origin}/api/hooks/${HOOK_ID}/${CANDIDATE_TOKEN}`;
    try {
      served.set(key('chirpline', '1.0.0'), {
        name: 'chirpline',
        version: '1.0.0',
        bundle: CHIRPLINE,
        manifest: pluginManifest(declarativePlugin(JSON.parse(CHIRPLINE))),
      });
      const lines: unknown[] = [];
      const t = setup({
        // The target listens on loopback, which the proxy refuses: stand it in for a LAN service.
        plugins: { fetchAddresses: { classify: () => 'private' } },
        log: {
          info: (m) => lines.push(m),
          warn: (m) => lines.push(m),
          error: (m) => lines.push(m),
        },
      });
      await t.deps.plugins.start();
      const installed = await install(t, 'chirpline', '1.0.0');
      if (!installed.ok) throw new Error(installed.reason);

      const saved = await t.deps.plugins.saveSettings('chirpline', { webhook: hook });
      // Never a hint of its last characters: a url is not token-like.
      expect(saved.settings).toEqual({ webhook: { set: true } });
      expect(JSON.stringify(findPluginSettings(t.db, 'chirpline'))).not.toMatch(LEAK);

      const stored = await t.deps.plugins.testSettings('chirpline', { webhook: { set: true } });
      expect(stored).toEqual({ ok: true, message: 'Connected to the Chirpline channel general' });
      const tested = await t.deps.plugins.testSettings('chirpline', { webhook: candidate });
      expect(tested).toMatchObject({ ok: true });
      expect(seen).toEqual([
        { method: 'GET', url: `/api/hooks/${HOOK_ID}/${HOOK_TOKEN}` },
        { method: 'GET', url: `/api/hooks/${HOOK_ID}/${CANDIDATE_TOKEN}` },
      ]);

      const shown = [
        lines,
        t.events,
        t.deps.plugins.list(),
        t.deps.plugins.getSettings('chirpline'),
        stored,
        tested,
      ];
      expect(JSON.stringify(shown)).not.toMatch(LEAK);

      // Stopped, the plugin's zod cannot check a save: the server refuses a bad url itself.
      await t.deps.plugins.disable('chirpline');
      for (const [bad, why] of [
        [
          `http://hookuser:${BAD_PASSWORD}@${origin.slice('http://'.length)}/api/hooks/${BAD_TOKEN}`,
          /user name/,
        ],
        [
          `ftp://${origin.slice('http://'.length)}/api/hooks/${BAD_TOKEN}`,
          /https:\/\/ or http:\/\//,
        ],
        [`${origin}/api/hooks/${BAD_TOKEN}#frag`, /fragment/],
      ] as const) {
        const refused = t.deps.plugins.saveSettings('chirpline', { webhook: bad });
        await expect(refused, bad).rejects.toMatchObject({
          code: 'settings-invalid',
          issues: [{ path: 'webhook', message: expect.stringMatching(why) }],
        });
        await refused.catch((e: unknown) => {
          expect(JSON.stringify(e)).not.toMatch(BAD_LEAK);
        });
      }
      await t.deps.plugins.saveSettings('chirpline', { webhook: hook });
    } finally {
      target.close();
    }
  });
});
