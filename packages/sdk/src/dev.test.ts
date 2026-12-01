import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DevSync, type DevSyncEvent, serverVerdict } from './dev.ts';
import type { LintResult } from './lint.ts';

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));
let root: string;
let project: string;
let folder: string;
let out: string[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'transcoda-dev-'));
  folder = join(root, 'plugins');
  project = join(root, 'work', 'tidy');
  await mkdir(join(project, 'dist'), { recursive: true });
  await mkdir(folder);
  out = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

const lintAs =
  (name: string, version: string, problems: string[] = []) =>
  async (file: string): Promise<LintResult> => ({
    file,
    problems,
    plugin: { name, version, sdk: '^1', nodes: 1 },
  });

/** Looks until a look returns an event, as the timer would. */
async function settle(sync: DevSync): Promise<DevSyncEvent | null> {
  for (let i = 0; i < 4; i++) {
    const event = await sync.look();
    if (event !== null) return event;
  }
  return null;
}

describe('dev: taking each build into the folder', () => {
  it('copies a new build once it holds still, under the plugin name, and only when it changed', async () => {
    const sync = new DevSync({
      project,
      folder,
      out: (l) => out.push(l),
      lint: lintAs('tidy', '0.1.0', ['tidy:wait: no migration from version 1']),
    });
    expect(await sync.look()).toBeNull(); // nothing built yet
    await writeFile(join(project, 'dist', 'tidy-0.1.0.js'), 'export default 1;\n');
    expect(await sync.look()).toBeNull(); // first sight: wait one look
    expect(await sync.look()).toEqual({
      name: 'tidy',
      version: '0.1.0',
      file: 'tidy.js',
      copied: true,
    });
    expect(await readFile(join(folder, 'tidy.js'), 'utf8')).toBe('export default 1;\n');
    expect(out).toEqual([
      'lint: tidy:wait: no migration from version 1',
      `copied tidy-0.1.0.js to ${join(folder, 'tidy.js')}`,
    ]);
    expect(await settle(sync)).toBeNull(); // unchanged
    expect(await readdir(folder)).toEqual(['tidy.js']); // no temporary file left
  });

  it('replaces the copy when the plugin is renamed, so Transcoda never sees two', async () => {
    let name = 'tidy';
    const sync = new DevSync({
      project,
      folder,
      out: () => {},
      lint: (f) => lintAs(name, '0.1.0')(f),
    });
    await writeFile(join(project, 'dist', 'tidy-0.1.0.js'), 'export default 1;\n');
    await settle(sync);
    name = 'neat';
    await writeFile(join(project, 'dist', 'tidy-0.1.0.js'), 'export default 22;\n');
    expect(await settle(sync)).toMatchObject({ name: 'neat', file: 'neat.js' });
    expect(await readdir(folder)).toEqual(['neat.js']);
  });

  it('copies nothing when the project sits in the folder: Transcoda reads its dist/', async () => {
    const inside = join(folder, 'tidy');
    await mkdir(join(inside, 'dist'), { recursive: true });
    await writeFile(join(inside, 'dist', 'tidy-0.1.0.js'), 'export default 1;\n');
    const sync = new DevSync({
      project: inside,
      folder,
      out: (l) => out.push(l),
      lint: lintAs('tidy', '0.1.0'),
    });
    expect(await settle(sync)).toEqual({
      name: 'tidy',
      version: '0.1.0',
      file: 'tidy/dist/tidy-0.1.0.js',
      copied: false,
    });
    expect(await readdir(folder)).toEqual(['tidy']);
    expect(out).toEqual(['built tidy/dist/tidy-0.1.0.js; Transcoda reads it from the project']);
  });
});

describe('dev: what Transcoda made of it', () => {
  const event: DevSyncEvent = { name: 'tidy', version: '0.1.0', file: 'tidy.js', copied: true };
  const answer = (body: unknown, status = 200) => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const impl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { impl, calls };
  };
  const plugin = {
    name: 'tidy',
    version: '0.1.0',
    state: 'running',
    stateReason: null,
    development: true,
  };

  it('asks plugins.list with the token and reports a load', async () => {
    const { impl, calls } = answer({ plugins: [plugin], development: { on: true, refused: [] } });
    expect(await serverVerdict('http://transcoda.test:8080/', 'tcd_x', event, impl)).toBe(
      'Transcoda loaded tidy 0.1.0 (running)',
    );
    expect(calls[0]?.url).toBe('http://transcoda.test:8080/api/v1/plugins');
    expect((calls[0]?.init?.headers ?? {}) as Record<string, string>).toMatchObject({
      authorization: 'Bearer tcd_x',
    });
  });

  it('reports a refusal with its reason, the mode being off, and not yet', async () => {
    const refused = answer({
      plugins: [],
      development: {
        on: true,
        refused: [{ file: 'tidy.js', reason: 'a plugin named tidy is installed' }],
      },
    });
    expect(await serverVerdict('http://t', 'k', event, refused.impl)).toBe(
      'Transcoda did not load tidy.js: a plugin named tidy is installed',
    );
    const off = answer({ plugins: [], development: { on: false, refused: [] } });
    expect(await serverVerdict('http://t', 'k', event, off.impl)).toMatch(/developer mode is off/);
    const older = answer({
      plugins: [{ ...plugin, version: '0.0.9' }],
      development: { on: true, refused: [] },
    });
    expect(await serverVerdict('http://t', 'k', event, older.impl)).toBeNull();
    const denied = answer({}, 401);
    expect(await serverVerdict('http://t', 'k', event, denied.impl)).toMatch(/answered 401/);
  });
});

describe('dev: the command line', () => {
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [CLI, 'dev', ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ...env },
    });
    return { code: r.status, err: r.stderr };
  };

  it('needs the folder, an existing one, the server and token together, and an installed build', () => {
    expect(run([])).toMatchObject({
      code: 1,
      err: expect.stringContaining('dev needs the developer-mode folder'),
    });
    expect(run(['--to', join(root, 'nope')])).toMatchObject({
      code: 1,
      err: expect.stringContaining('does not exist'),
    });
    expect(run(['--server', 'http://t'], { TRANSCODA_PLUGIN_DEV_DIR: folder })).toMatchObject({
      code: 1,
      err: expect.stringContaining('--server and --token go together'),
    });
    expect(run(['--to', folder])).toMatchObject({
      code: 1,
      err: expect.stringContaining('run npm install first'),
    });
    expect(run(['--to', folder, '--fast'])).toMatchObject({
      code: 1,
      err: expect.stringContaining('unexpected argument "--fast"'),
    });
  });
});
