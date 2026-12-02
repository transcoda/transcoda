import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { buildVersion } from '@transcoda/shared';
import { defineConfig, type UserConfig } from 'tsdown';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/** The commit being built: TRANSCODA_COMMIT (the image build passes it), else git, else unknown. */
function commit(): string | null {
  if (process.env.TRANSCODA_COMMIT) return process.env.TRANSCODA_COMMIT;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch {
    return null;
  }
}

// TRANSCODA_RELEASE=true only for a release tag's image (docker.yml); everything else is -dev.
const version = buildVersion(pkg.version, {
  release: process.env.TRANSCODA_RELEASE === 'true',
  commit: commit(),
});

const base = {
  format: 'esm',
  platform: 'node',
  target: 'node26',
  outDir: 'dist',
  // dist also holds tsc -b declaration output; only replace our own file.
  clean: false,
  dts: false,
  sourcemap: false,
  outExtensions: () => ({ js: '.js' }),
} satisfies UserConfig;

// A plugin bundle and the host run under a permission allow-list that excludes
// /app/node_modules, so zod and the workspace packages are inlined; only `node:` stays external.
const standalone = { deps: { alwaysBundle: [/^@transcoda\//, 'zod'] } } satisfies UserConfig;
/** One file with every chunk inlined: QuickJS loads its WebAssembly module by a dynamic import. */
const scriptHost = {
  deps: { alwaysBundle: [/^@transcoda\//, 'zod', /^quickjs-emscripten-core/, /^@jitl\//] },
  outputOptions: { codeSplitting: false },
} satisfies UserConfig;

export default defineConfig([
  {
    ...base,
    name: 'server',
    entry: { main: 'src/main.ts' },
    // Workspace packages ship TypeScript source, so inline them; everything else is a
    // declared dependency resolved from node_modules at runtime.
    deps: { alwaysBundle: [/^@transcoda\//] },
    define: { 'process.env.TRANSCODA_VERSION': JSON.stringify(version) },
  },
  // `pnpm build:host` builds just these two (see package.json) for `pnpm dev`.
  { ...base, ...standalone, name: 'host', entry: { 'plugin-host': 'src/plugin-host/main.ts' } },
  // The script host (docs/dev/scripts.md) runs under a read grant for its own file only, so
  // QuickJS and its WebAssembly (inlined as data in the single-file variant) go into that file.
  {
    ...base,
    ...scriptHost,
    name: 'script-host',
    entry: { 'script-host': 'src/script-host/main.ts' },
  },
  // The image's sandbox job runs the denial suite against the built plugin host, and
  // `--check-script-host` the script host with its probe (src/script-host/testing/probe-host.ts).
  ...(process.env.TRANSCODA_BUILD_FIXTURES === '1'
    ? [
        {
          ...base,
          ...standalone,
          name: 'fixtures',
          entry: { 'fixtures/denial-0.1.0': 'src/plugins/testing/fixtures/denial.plugin.ts' },
        } satisfies UserConfig,
        {
          ...base,
          ...scriptHost,
          name: 'script-host-probe',
          entry: { 'fixtures/script-host-probe': 'src/script-host/testing/probe-host.ts' },
        } satisfies UserConfig,
      ]
    : []),
]);
