import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JsonValue } from '@transcoda/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createPlugin } from './create.ts';
import { TEMPLATES } from './create-templates.ts';
import {
  lintBundle,
  lintBundleText,
  lintPackage,
  lintPlugin,
  migrationProblems,
  runLint,
} from './lint.ts';
import { defineNode } from './node.ts';

// Projects live inside this package (git-ignored `.local/`); a node_modules link makes their
// `@transcoda/sdk` import resolve to this SDK, so tsdown bundles it as a published one would be.
const LOCAL = fileURLToPath(new URL('../.local/', import.meta.url));
const SDK_DIR = fileURLToPath(new URL('..', import.meta.url));
const TSDOWN = fileURLToPath(new URL('../../../node_modules/.bin/tsdown', import.meta.url));
let root: string;

beforeAll(async () => {
  await mkdir(LOCAL, { recursive: true });
  root = await mkdtemp(join(LOCAL, 'lint-'));
  await mkdir(join(root, 'node_modules/@transcoda'), { recursive: true });
  await symlink(SDK_DIR, join(root, 'node_modules/@transcoda/sdk'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const lines = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, o: (l: string) => out.push(l), e: (l: string) => err.push(l) };
};

describe('the starters pass lint', () => {
  it.each(TEMPLATES)(
    'the built %s starter has no problems',
    async (template) => {
      const name = `lint-${template}`;
      const dir = join(root, name);
      await createPlugin({ name, template, dir });
      const built = spawnSync(TSDOWN, [], { cwd: dir, encoding: 'utf8' });
      expect(built.status, built.stderr + built.stdout).toBe(0);
      const l = lines();
      expect(await runLint(dir, l.o, l.e)).toBe(0);
      expect(l.err).toEqual([]);
      expect(l.out).toEqual([
        `${join(dir, 'dist', `${name}-0.1.0.js`)}: ok (${name} 0.1.0, 1 node)`,
      ]);
    },
    60_000,
  );
});

describe('the bundle text', () => {
  it.each([
    ['eval("1")', 'uses eval(): no dynamic code'],
    ['new Function("return 1")', 'uses new Function: no dynamic code'],
    ['const f = Function("x")', 'calls Function(): no dynamic code'],
    ['await import(name)', 'uses a dynamic import(): no code may be loaded at run time'],
    [
      "import { readFile } from 'node:fs/promises';",
      'uses node:fs/promises, which the sandbox refuses',
    ],
    ["import 'node:child_process';", 'uses node:child_process, which the sandbox refuses'],
    [
      "import x from 'left-pad';",
      'imports "left-pad": a bundle must be self-contained (only node: built-ins stay outside)',
    ],
    ['const x = require("y")', 'calls require(): a bundle is an ES module and self-contained'],
    [
      'await fetch("https://example.com")',
      'uses the global fetch: the network is reachable only through ctx.plugin.fetch',
    ],
    [
      'globalThis.fetch',
      'uses the global fetch: the network is reachable only through ctx.plugin.fetch',
    ],
    ['process.binding("fs")', 'uses process.binding'],
  ])('%s', (code, problem) => {
    expect(lintBundleText(code)).toContain(problem);
  });

  it('lets through what bundles carry legitimately', () => {
    const ok = [
      "import { createHash } from 'node:crypto';",
      'try { new Function(""); } catch {}', // zod's probe
      'const res = await ctx.plugin.fetch({ url });',
      'import.meta.url; retrieval(); evaluate(x); myFunction(1);',
      'async fetch() { throw new FetchRefused("core nodes have no integration"); }',
    ].join('\n');
    expect(lintBundleText(ok)).toEqual([]);
  });
});

const settings = z.object({ minutes: z.number().default(5) });
const node = (extra: Record<string, unknown> = {}) =>
  defineNode({
    type: 'tidy:wait',
    version: 1,
    kind: 'condition',
    title: 'Long enough?',
    description: 'Branches on the duration.',
    icon: 'clock',
    inputs: [{ id: 'file', label: 'File', type: 'file' }],
    outputs: [
      { id: 'pass', label: 'Yes', type: 'file' },
      { id: 'else', label: 'No', type: 'file' },
    ],
    settings,
    async decide() {
      return { port: 'pass', reason: 'yes' };
    },
    ...extra,
  });
const plugin = (extra: Record<string, unknown> = {}) => ({
  name: 'tidy',
  version: '1.0.0',
  sdk: '^1',
  nodes: [node()],
  ...extra,
});

describe('the plugin', () => {
  it('a sound plugin has no problems', () => {
    expect(lintPlugin(plugin())).toEqual([]);
  });

  it('finds what the host and the installer would refuse', () => {
    expect(lintPlugin({ nodes: [] })).toEqual([
      'the bundle has no plugin default export (export default definePlugin({ ... }))',
    ]);
    expect(lintPlugin(plugin({ name: 'Tidy', nodes: [] }))).toEqual([
      expect.stringContaining('manifest name'),
    ]);
    expect(lintPlugin(plugin({ version: 'one' }))).toContain(
      'version "one" is not a semver version (1.2.3)',
    );
    expect(lintPlugin(plugin({ sdk: '^2' }), '1.9.0')).toContain(
      'sdk "^2" does not include SDK 1.9.0, so Transcoda would not load it',
    );
    expect(lintPlugin(plugin({ sdk: 'soon' }))).toContain(
      `sdk "soon" is not a semver range (for example '^1')`,
    );
    expect(lintPlugin(plugin({ nodes: [node({ type: 'other:wait' })] }))).toContain(
      'plugin tidy: node type other:wait must start with tidy:',
    );
    expect(lintPlugin(plugin({ nodes: [node(), node()] }))).toContain(
      'node type tidy:wait is defined twice',
    );
    const secretNode = node({
      settings: z.object({ key: z.string().meta({ format: 'password' }) }),
    });
    expect(lintPlugin(plugin({ nodes: [secretNode] }))).toEqual([
      expect.stringContaining('settings may not contain a secret'),
    ]);
  });

  it('checks the declared network origins', () => {
    // As a bundle built against an older SDK could carry it: defineIntegration would refuse it.
    const integration = {
      id: 'tidy',
      title: 'Tidy',
      settings: z.object({ url: z.url() }),
      allowedOrigins: ['$settings.nowhere'],
      async test() {
        return { ok: true, message: 'ok' };
      },
    };
    expect(lintPlugin(plugin({ integration }))).toContain(
      'integration tidy: allowedOrigins $settings.nowhere names no setting',
    );
  });
});

describe('migrations', () => {
  const step = (from: number, to: number) => ({
    from,
    to,
    risk: 'safe' as const,
    note: 'n',
    migrate: (s: JsonValue) => s,
  });
  const of = (version: number, migrations: ReturnType<typeof step>[]) =>
    migrationProblems({ type: 'tidy:wait', version, migrations });

  it('a version bump needs a migration into it, with no gap, fork or overshoot', () => {
    expect(of(1, [])).toEqual([]);
    expect(of(3, [step(1, 2), step(2, 3)])).toEqual([]);
    expect(of(3, [step(1, 3)])).toEqual([]);
    // A plugin major may drop old versions: the chain starts at the oldest one it keeps.
    expect(of(4, [step(3, 4)])).toEqual([]);
    expect(of(2, [])).toEqual([
      'tidy:wait: version 2 has no migration into it; add one from the version before, so saved workflows keep working',
    ]);
    expect(of(3, [step(1, 2)])).toEqual([
      'tidy:wait: version 3 has no migration into it; add one from the version before, so saved workflows keep working',
    ]);
    expect(of(4, [step(1, 2), step(3, 4)])).toEqual([
      'tidy:wait: no migration from version 2 (on the way from 1 to 4)',
    ]);
    expect(of(3, [step(1, 2), step(1, 3), step(2, 3)])).toEqual([
      'tidy:wait: 2 migrations start at version 1; keep one',
    ]);
    expect(of(2, [step(1, 3)])).toEqual([
      "tidy:wait: migration 1 → 3 goes past the node's version 2",
    ]);
    expect(of(2, [{ ...step(1, 2), note: '' }])).toEqual([
      'tidy:wait: migration 1 → 2 has no note',
    ]);
  });
});

describe('the project and the command', () => {
  it('package.json must agree with the bundle and have no runtime dependencies', () => {
    const built = { version: '1.0.0', sdk: '^1' };
    expect(lintPackage({ version: '1.0.0', transcoda: { sdk: '^1' } }, built)).toEqual([]);
    expect(
      lintPackage(
        {
          version: '1.1.0',
          transcoda: { sdk: '^1.6' },
          dependencies: { zod: '4' },
          scripts: { postinstall: 'x' },
        },
        built,
      ),
    ).toEqual([
      'package.json: "dependencies" must be empty (zod); a bundle inlines everything, so use devDependencies',
      'package.json: no "postinstall" script',
      "package.json: version 1.1.0 differs from the bundle's 1.0.0; rebuild",
      `package.json: transcoda.sdk "^1.6" differs from the plugin's sdk "^1"`,
    ]);
  });

  it('a bundle that does not load, is misnamed or exports no plugin is a problem per line', async () => {
    const dir = join(root, 'bad');
    await mkdir(join(dir, 'dist'), { recursive: true });
    const broken = join(dir, 'dist', 'broken.js');
    await writeFile(broken, 'throw new Error("boom");\n');
    expect((await lintBundle(broken)).problems).toEqual(['the bundle does not load: boom']);
    const empty = join(dir, 'dist', 'empty.js');
    await writeFile(empty, 'export const x = 1;\n');
    expect((await lintBundle(empty)).problems).toEqual([
      'the bundle has no plugin default export (export default definePlugin({ ... }))',
    ]);
    const l = lines();
    expect(await runLint(dir, l.o, l.e)).toBe(1);
    expect(l.err).toEqual([
      `${broken}: the bundle does not load: boom`,
      `${empty}: the bundle has no plugin default export (export default definePlugin({ ... }))`,
    ]);
  });

  it('says when there is nothing to lint', async () => {
    const dir = join(root, 'unbuilt');
    await mkdir(dir);
    const l = lines();
    expect(await runLint(dir, l.o, l.e)).toBe(1);
    expect(l.err).toEqual([`${join(dir, 'dist')}: no bundle; run npm run build first`]);
  });
});
