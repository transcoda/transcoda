import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PluginManifest } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DevBundle, DevFolder } from './dev-folder.ts';

// The folder's own checks on a probed bundle, with a stand-in for the host's answer: a host that
// claims "declarative" for JavaScript (which the real host never does) is still refused.
const manifest = (name: string, declarative: boolean): PluginManifest => ({
  name,
  version: '1.0.0',
  sdk: '^1',
  nodes: [],
  integration: null,
  triggers: [],
  hooks: [],
  ...(declarative ? { declarative: true } : {}),
});

describe('DevFolder, the declarative claim', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tc-devfolder-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  function folder(claim: boolean) {
    const loaded: DevBundle[] = [];
    const f = new DevFolder({
      dir,
      sdkVersion: '1.12.0',
      log: { info: () => {}, warn: () => {}, error: () => {} } as never,
      taken: () => new Set(),
      probe: async (b) => ({ ok: true, manifest: manifest(b.file.split('.')[0] ?? '', claim) }),
      load: async (b) => {
        loaded.push(b);
      },
      unload: async () => {},
      serial: (fn) => fn(),
      changed: () => {},
      pollMs: 60_000,
    });
    return { f, loaded };
  }

  it('refuses a JavaScript bundle whose probe claims to be declarative', async () => {
    await writeFile(join(dir, 'tidy.js'), 'export default {};\n');
    const { f, loaded } = folder(true);
    await f.start();
    expect(loaded).toEqual([]);
    expect(f.refused()).toEqual([
      {
        file: 'tidy.js',
        reason: 'the manifest says the plugin is declarative, but its bundle is JavaScript',
      },
    ]);
    await f.stop();
  });

  it('loads a document with the claim, and code without one', async () => {
    await copyFile(
      new URL('../../../../../examples/plugins/larchlight.plugin.json', import.meta.url),
      join(dir, 'larchlight.plugin.json'),
    );
    const claiming = folder(true);
    await claiming.f.start();
    await claiming.f.stop();
    expect(claiming.loaded.map((b) => b.manifest.declarative)).toEqual([true]);

    await rm(join(dir, 'larchlight.plugin.json'));
    await writeFile(join(dir, 'tidy.js'), 'export default {};\n');
    const plain = folder(false);
    await plain.f.start();
    await plain.f.stop();
    expect(plain.loaded.map((b) => b.file)).toEqual(['tidy.js']);
  });
});
