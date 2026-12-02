import { createHash } from 'node:crypto';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTING_KEYS, setSetting } from '../../db/repos/settings.ts';
import type { PluginIsolation } from '../../platform/config.ts';
import { fixturePluginPath } from '../testing/build.ts';
import { indexUrl, install, pidOf, serve, setup, useTestCatalog } from './testing.ts';

useTestCatalog();

// Plugin developer mode (TRANSCODA_PLUGIN_DEV_DIR plus the Settings switch), end to end over the
// real host. Isolation uses the same setpriv stand-in as service.isolation.test.ts.
const skip = 'while [ "$1" != "--" ]; do shift; done\nshift\n';

describe('plugin developer mode', () => {
  let scratch: string;
  let dir: string;

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'tc-devdir-'));
    dir = join(scratch, 'bundles');
    await mkdir(dir);
  });
  afterEach(() => rm(scratch, { recursive: true, force: true }));

  const switchOn = (t: ReturnType<typeof setup>) =>
    setSetting(t.db, SETTING_KEYS.pluginDevMode, true, new Date());

  it('is off by default: the folder is not read until the switch is on, and the switch alone loads it', async () => {
    await copyFile(fixturePluginPath('example'), join(dir, 'example.js'));
    const t = setup({ devDir: dir });
    await t.deps.plugins.start();
    expect(t.deps.plugins.listing()).toMatchObject({
      plugins: [],
      development: { on: false, refused: [] },
    });
    switchOn(t);
    t.deps.plugins.applyDevMode(true);
    await vi.waitFor(() => expect(t.deps.plugins.get('example')?.state).toBe('running'));
    expect(t.deps.plugins.listing().development).toEqual({ on: true, refused: [] });
    expect(t.deps.plugins.get('example')).toMatchObject({
      development: true,
      catalogUrl: null,
      declarative: false,
    });
    expect(t.deps.nodes.get('example:note')?.unavailable?.()).toBeNull();

    t.deps.plugins.applyDevMode(false);
    await vi.waitFor(() => expect(t.deps.plugins.listing().development.on).toBe(false));
    await vi.waitFor(() => expect(t.deps.plugins.get('example')).toBeNull());
    expect(t.deps.nodes.get('example:note')).toBeUndefined();
  });

  it('loads a declarative plugin document, in the folder or one folder down', async () => {
    const example = new URL(
      '../../../../../examples/plugins/larchlight.plugin.json',
      import.meta.url,
    );
    await mkdir(join(dir, 'larchlight'));
    await copyFile(example, join(dir, 'larchlight', 'larchlight.plugin.json'));
    // Other JSON in the folder is not a plugin.
    await writeFile(join(dir, 'larchlight', 'package.json'), '{}');
    const t = setup({ devDir: dir });
    switchOn(t);
    await t.deps.plugins.start();
    t.deps.plugins.applyDevMode(true);
    await vi.waitFor(() => expect(t.deps.plugins.get('larchlight')?.state).toBe('running'));
    expect(t.deps.plugins.get('larchlight')).toMatchObject({
      development: true,
      declarative: true,
    });
    expect(t.deps.nodes.get('larchlight:rescan')?.unavailable?.()).toBeNull();
    expect(t.deps.plugins.listing().development.refused).toEqual([]);
  });

  it('the switch without TRANSCODA_PLUGIN_DEV_DIR does nothing', async () => {
    const t = setup();
    switchOn(t);
    await t.deps.plugins.start();
    t.deps.plugins.applyDevMode(true);
    expect(t.deps.plugins.listing().development).toEqual({ on: false, refused: [] });
  });

  it('runs a development bundle like any plugin: through setpriv, as a plugin user, from a staged copy', async () => {
    const runDir = join(scratch, 'run');
    await mkdir(runDir);
    const invocations = join(scratch, 'invocations.log');
    const fake = join(scratch, 'setpriv');
    await writeFile(fake, `#!/bin/sh\necho "$*" >> '${invocations}'\n${skip}${skip}exec "$@"\n`);
    await chmod(fake, 0o755);
    const isolation: PluginIsolation = { uid: 65001, gid: 65001, runDir, setprivPath: fake };
    await mkdir(join(dir, 'example', 'dist'), { recursive: true });
    await copyFile(fixturePluginPath('example'), join(dir, 'example', 'dist', 'example-0.1.0.js'));
    const t = setup({ devDir: dir, isolation });
    switchOn(t);
    await t.deps.plugins.start();
    expect(t.deps.plugins.get('example')).toMatchObject({ state: 'running', development: true });
    const staged = join(await realpath(runDir), 'example-0.1.0.js');
    expect(await readdir(runDir)).toEqual(['example-0.1.0.js']);
    const lines = (await readFile(invocations, 'utf8')).split('\n').filter((l) => l !== '');
    // The manifest probe and the plugin itself: both as a plugin user, never the server's.
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatch(/^--reuid=6500\d --regid=65001 /);
    expect(lines[1]).toContain(`--allow-fs-read=${staged}`);
    expect(lines.join('\n')).not.toContain(dir);
  });

  it('refuses a bundle with the name of an installed plugin and says why; the installed one keeps running', async () => {
    await serve('example');
    const t = setup({ devDir: dir, plugins: { devPollMs: 20 } });
    await t.deps.plugins.start();
    await install(t, 'example');
    await copyFile(fixturePluginPath('example'), join(dir, 'example.js'));
    switchOn(t);
    t.deps.plugins.applyDevMode(true);
    await vi.waitFor(() => expect(t.deps.plugins.listing().development.refused).toHaveLength(1));
    expect(t.deps.plugins.listing().development.refused).toEqual([
      {
        file: 'example.js',
        reason:
          'a plugin named example is already installed; a development plugin never replaces it. Remove the installed one, or give the development plugin another name',
      },
    ]);
    expect(t.deps.plugins.get('example')).toMatchObject({
      catalogUrl: indexUrl,
      development: false,
      state: 'running',
    });
    // Once the installed one is removed, the development bundle loads; the catalog cannot then
    // install over it either.
    await t.deps.plugins.remove('example');
    await vi.waitFor(() => expect(t.deps.plugins.get('example')?.development).toBe(true), {
      timeout: 5000,
    });
    expect(await install(t, 'example')).toEqual({
      ok: false,
      reason: 'plugin example is already installed',
    });
  });

  it('reloads a bundle that changed, keeps a disabled one disabled, and unloads one that is deleted', async () => {
    const file = join(dir, 'example.js');
    await copyFile(fixturePluginPath('example'), file);
    const t = setup({ devDir: dir, plugins: { devPollMs: 20 } });
    switchOn(t);
    await t.deps.plugins.start();
    const before = pidOf(t, 'example');
    await writeFile(file, `${await readFile(file, 'utf8')}\n// edited\n`);
    await vi.waitFor(() => expect(t.deps.plugins.pid('example')).not.toBe(before), {
      timeout: 5000,
    });
    await vi.waitFor(() => expect(t.deps.plugins.get('example')?.state).toBe('running'));

    await t.deps.plugins.disable('example');
    await writeFile(file, `${await readFile(file, 'utf8')}\n// again\n`);
    await vi.waitFor(
      async () => {
        const detail = t.deps.plugins.get('example');
        expect(detail?.provenance.sha256).toBe(
          createHash('sha256')
            .update(await readFile(file))
            .digest('hex'),
        );
      },
      { timeout: 5000 },
    );
    expect(t.deps.plugins.get('example')?.state).toBe('disabled');

    await rm(file);
    await vi.waitFor(() => expect(t.deps.plugins.get('example')).toBeNull(), { timeout: 5000 });
  });

  it('a development plugin is removed from its folder, not from the Plugins page', async () => {
    await copyFile(fixturePluginPath('example'), join(dir, 'example.js'));
    const t = setup({ devDir: dir });
    switchOn(t);
    await t.deps.plugins.start();
    await expect(t.deps.plugins.remove('example')).rejects.toThrow(
      'example is a development plugin: delete its bundle from the development folder, or turn developer mode off',
    );
  });

  it('lists a bundle that does not start as refused, with the reason', async () => {
    await writeFile(join(dir, 'broken.js'), 'export default 42;\n');
    const t = setup({ devDir: dir });
    switchOn(t);
    await t.deps.plugins.start();
    expect(t.deps.plugins.listing().development).toEqual({
      on: true,
      refused: [{ file: 'broken.js', reason: expect.stringContaining('no plugin default export') }],
    });
  });
});
