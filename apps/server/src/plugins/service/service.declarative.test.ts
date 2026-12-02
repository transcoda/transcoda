import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declarativePlugin, pluginManifest } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { findPlugin, findPluginSettings } from '../../db/repos/plugins.ts';
import { files, install, key, served, setup, signing, useTestCatalog } from './testing.ts';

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

const CHIRPLINE = readFileSync(
  fileURLToPath(new URL('../../../../../examples/plugins/chirpline.plugin.json', import.meta.url)),
  'utf8',
);

describe('a declarative plugin with a secret webhook url', () => {
  it('stores it sealed, shows it only as set, and sends its path only to its own origin', async () => {
    const seen: Array<{ method: string; url: string }> = [];
    const target = createServer((req, res) => {
      seen.push({ method: req.method ?? '', url: req.url ?? '' });
      res.setHeader('content-type', 'application/json').end('{"channel":"general"}');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
    const hook = `${origin}/api/hooks/4417/s3cr3t-Token-0123456789`;
    const candidate = `${origin}/api/hooks/4417/c4ndid4te-Token-0123456789`;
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
      expect(JSON.stringify(findPluginSettings(t.db, 'chirpline'))).not.toMatch(/s3cr3t|4417/);

      const stored = await t.deps.plugins.testSettings('chirpline', { webhook: { set: true } });
      expect(stored).toEqual({ ok: true, message: 'Connected to the Chirpline channel general' });
      const tested = await t.deps.plugins.testSettings('chirpline', { webhook: candidate });
      expect(tested).toMatchObject({ ok: true });
      expect(seen).toEqual([
        { method: 'GET', url: '/api/hooks/4417/s3cr3t-Token-0123456789' },
        { method: 'GET', url: '/api/hooks/4417/c4ndid4te-Token-0123456789' },
      ]);

      const shown = [
        lines,
        t.events,
        t.deps.plugins.list(),
        t.deps.plugins.getSettings('chirpline'),
        stored,
        tested,
      ];
      expect(JSON.stringify(shown)).not.toMatch(/s3cr3t|c4ndid4te|4417/);

      // Stopped, the plugin's zod cannot check a save: the server refuses a bad url itself.
      await t.deps.plugins.disable('chirpline');
      for (const [bad, why] of [
        [`http://user:pw@${origin.slice('http://'.length)}/api/hooks/s3cr3t`, /user name/],
        [`ftp://${origin.slice('http://'.length)}/api/hooks/s3cr3t`, /https:\/\/ or http:\/\//],
        [`${origin}/api/hooks/s3cr3t#frag`, /fragment/],
      ] as const) {
        const refused = t.deps.plugins.saveSettings('chirpline', { webhook: bad });
        await expect(refused, bad).rejects.toMatchObject({
          code: 'settings-invalid',
          issues: [{ path: 'webhook', message: expect.stringMatching(why) }],
        });
        await refused.catch((e: unknown) => {
          expect(JSON.stringify(e)).not.toMatch(/s3cr3t|user:pw/);
        });
      }
      await t.deps.plugins.saveSettings('chirpline', { webhook: hook });
    } finally {
      target.close();
    }
  });
});
