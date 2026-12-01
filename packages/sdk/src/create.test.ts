import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateError, createPlugin, nameProblem } from './create.ts';
import { TEMPLATES } from './create-templates.ts';
import { pluginManifest } from './plugin.ts';
import { fakeHookContext, runDecide } from './testing.ts';

// Projects are written inside this package (git-ignored `.local/`), so their `zod` import resolves
// to this SDK's zod, and a node_modules link makes `@transcoda/sdk` this SDK (a project's own
// package.json is the nearest one, so the package cannot reference itself by name there): the
// starter is imported and run as written.
const LOCAL = fileURLToPath(new URL('../.local/', import.meta.url));
const SDK_DIR = fileURLToPath(new URL('..', import.meta.url));
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));
let root: string;

beforeAll(async () => {
  await mkdir(LOCAL, { recursive: true });
  root = await mkdtemp(join(LOCAL, 'create-'));
  await mkdir(join(root, 'node_modules/@transcoda'), { recursive: true });
  await symlink(SDK_DIR, join(root, 'node_modules/@transcoda/sdk'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

describe('create', () => {
  it.each(TEMPLATES)(
    'the %s starter is a working plugin with a build, tests, CI and AGENTS.md',
    async (template) => {
      const name = `tidy-${template}`;
      const dir = join(root, name);
      const made = await createPlugin({ name, template, dir, sdkVersion: '1.8.0' });
      expect(made.files).toEqual(
        expect.arrayContaining([
          '.github/workflows/release.yml',
          '.gitignore',
          'AGENTS.md',
          'README.md',
          'package.json',
          'src/index.ts',
          'tsconfig.json',
          'tsdown.config.ts',
        ]),
      );
      expect(made.files.some((f) => f.endsWith('.test.ts'))).toBe(true);
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
      expect(pkg).toMatchObject({ version: '0.1.0', transcoda: { sdk: '^1' } });
      expect(pkg.devDependencies['@transcoda/sdk']).toBe('^1.8.0');
      expect(await readFile(join(dir, 'tsdown.config.ts'), 'utf8')).toContain(
        `const name = '${name}';`,
      );
      const plugin = (await import(join(dir, 'src/index.ts'))).default;
      const manifest = pluginManifest(plugin);
      expect(manifest).toMatchObject({ name, version: '0.1.0', sdk: '^1' });
      expect(manifest.nodes.every((t) => t.startsWith(`${name}:`))).toBe(true);
      expect(manifest.integration).toBe(template === 'condition' ? null : name);
    },
  );

  it('the condition starter decides on the file size', async () => {
    const dir = join(root, 'size-check');
    await createPlugin({ name: 'size-check', template: 'condition', dir });
    const { largerThan } = await import(join(dir, 'src/larger-than.ts'));
    const ctx = fakeHookContext();
    const big = { ...ctx, file: { ...ctx.file, sizeBytes: 5_000_000_000 } };
    expect(await runDecide(largerThan, big, {})).toMatchObject({ port: 'pass' });
  });

  it('refuses a bad or reserved name, an unknown template and a folder that is not empty', async () => {
    expect(nameProblem('Tidy')).toMatch(/is not a plugin name/);
    expect(nameProblem('catalog')).toBe('"catalog" is reserved');
    expect(nameProblem('tidy-names')).toBeNull();
    await expect(
      createPlugin({ name: 'x', template: 'nope', dir: join(root, 'x') }),
    ).rejects.toThrow('there is no template "nope"; choose one of notify, media-server, condition');
    const full = join(root, 'full');
    await mkdir(full);
    await writeFile(join(full, 'keep.txt'), 'mine');
    await expect(createPlugin({ name: 'full', template: 'notify', dir: full })).rejects.toThrow(
      CreateError,
    );
    expect(await readFile(join(full, 'keep.txt'), 'utf8')).toBe('mine');
  });
});

describe('the command line', () => {
  // The bin as npx runs it: a separate Node process over the entry file.
  const run = async (argv: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it('create writes the project and lists its files', async () => {
    const dir = join(root, 'cli-made');
    const r = await run(['create', 'cli-made', '--template', 'media-server', '--dir', dir]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Created cli-made (media-server) in ${dir}:`);
    expect(r.out).toContain('src/rescan.ts');
  });

  it('prints usage, and refuses what it does not know', async () => {
    expect((await run(['--help'])).out).toContain('transcoda-plugin create <name>');
    expect(await run(['build'])).toMatchObject({
      code: 1,
      err: expect.stringContaining('unknown command "build"'),
    });
    expect(await run(['create'])).toMatchObject({
      code: 1,
      err: expect.stringContaining('needs a plugin name'),
    });
    expect(await run(['create', 'Bad'])).toMatchObject({
      code: 1,
      err: expect.stringContaining('is not a plugin name'),
    });
  });
});
