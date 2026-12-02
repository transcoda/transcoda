import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { declarativePlugin, pluginManifest } from '@transcoda/sdk';
import type { PluginManifest } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { install, key, served, setup, signing, useTestCatalog } from './testing.ts';

useTestCatalog();

// "Tested with" (#498): release metadata the plugin release writes into the manifest and the
// catalog entry. The bundle never announces it, so the start check must not ask it to.
const EXAMPLE = readFileSync(
  fileURLToPath(new URL('../../../../../examples/plugins/larchlight.plugin.json', import.meta.url)),
  'utf8',
);
const TESTED = { larchlight: ['2.4.1.100', '2.5.0.12'] };

function serveExample(over: { manifest?: Partial<PluginManifest>; index?: unknown } = {}): void {
  const manifest = { ...pluginManifest(declarativePlugin(JSON.parse(EXAMPLE))), ...over.manifest };
  served.set(key('larchlight', '1.0.0'), {
    name: 'larchlight',
    version: '1.0.0',
    bundle: EXAMPLE,
    manifest,
    ...(over.index !== undefined
      ? { indexTestedWith: over.index as PluginManifest['testedWith'] | null }
      : {}),
  });
}

describe('tested service versions', () => {
  it('show in the catalog and on the installed plugin, and the plugin runs', async () => {
    signing.on = true;
    serveExample({ manifest: { testedWith: TESTED } });
    const t = setup({ catalogKeys: signing.keys });
    await t.deps.plugins.start();
    const catalog = await t.deps.plugins.catalog(true);
    const entry = catalog.catalogs[0]?.plugins.find((p) => p.name === 'larchlight');
    expect(entry?.versions[0]?.testedWith).toEqual(TESTED);
    const result = await install(t, 'larchlight', '1.0.0');
    if (!result.ok) throw new Error(result.reason);
    expect(result.plugin).toMatchObject({ testedWith: TESTED, state: 'running' });
    expect(t.deps.plugins.list().find((p) => p.name === 'larchlight')?.testedWith).toEqual(TESTED);
  });

  it('an older catalog that does not carry them installs without them', async () => {
    signing.on = true;
    serveExample({ manifest: { testedWith: TESTED }, index: null });
    const t = setup({ catalogKeys: signing.keys });
    await t.deps.plugins.start();
    const catalog = await t.deps.plugins.catalog(true);
    expect(catalog.catalogs[0]?.plugins[0]?.versions[0]?.testedWith).toBeNull();
    const result = await install(t, 'larchlight', '1.0.0');
    if (!result.ok) throw new Error(result.reason);
    expect(result.plugin).toMatchObject({ testedWith: null, state: 'running' });
  });

  it('a manifest that lists other builds than the catalog entry is refused', async () => {
    signing.on = true;
    serveExample({ manifest: { testedWith: TESTED }, index: { larchlight: ['2.4.1.100'] } });
    const t = setup({ catalogKeys: signing.keys });
    await t.deps.plugins.start();
    const result = await install(t, 'larchlight', '1.0.0');
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/other tested service versions than the catalog entry/),
    });
  });
});
