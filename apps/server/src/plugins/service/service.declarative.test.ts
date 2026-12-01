import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declarativePlugin, pluginManifest } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { findPlugin } from '../../db/repos/plugins.ts';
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
