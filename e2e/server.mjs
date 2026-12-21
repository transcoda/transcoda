// Starts the built server for the Playwright tests: a fresh config folder, the media from
// `pnpm fixtures` laid out as a small movie library, and nothing that reaches the network.
// Usage: node e2e/server.mjs (Playwright's webServer runs it; `pnpm build` and `pnpm fixtures` first).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT_ID, CLIENT_SECRET, ISSUER, SSO_SERVERS, startFakeIssuer } from './fake-issuer.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FIXTURES = join(ROOT, '.local', 'fixtures');
/** A fixed path, so pages that show a library's folder look the same on every machine. */
export const WORK = process.env.E2E_WORK ?? '/tmp/transcoda-e2e';
export const PORT = Number(process.env.E2E_PORT ?? 4173);

/** Invented titles only: each fixture becomes one movie in its own folder. */
const MOVIES = [
  ['otter-finch.mp4', 'Otter and Finch (2021)'],
  ['h264-big.mkv', 'Harbor Lights (1931)'],
  ['two-defaults.mkv', 'The Paper Lantern (1928)'],
  ['compliant.mkv', 'Quiet Meadow (1934)'],
];

for (const need of [join(FIXTURES, 'manifest.json'), join(ROOT, 'apps/server/dist/main.js')]) {
  if (!existsSync(need)) {
    console.error(`missing ${need}: run \`pnpm fixtures\` and \`pnpm build\` first`);
    process.exit(1);
  }
}

await rm(WORK, { recursive: true, force: true });
const dirs = ['config', 'transcode', 'run', 'media/movies'].map((d) => join(WORK, d));
for (const d of dirs) await mkdir(d, { recursive: true });

// Backdated an hour, so the library's settle window never treats them as still being written.
const past = new Date(Date.now() - 60 * 60 * 1000);
for (const [fixture, title] of MOVIES) {
  const folder = join(WORK, 'media/movies', title);
  await mkdir(folder);
  const dest = join(folder, `${title}${fixture.slice(fixture.lastIndexOf('.'))}`);
  await copyFile(join(FIXTURES, fixture), dest);
  await utimes(dest, past, past);
}

/** One built server on `port`, its folders under `dir`, with `env` on top. */
function serve(port, dir, env = {}) {
  return spawn(process.execPath, ['dist/main.js'], {
    cwd: join(ROOT, 'apps/server'),
    stdio: 'inherit',
    env: {
      ...process.env,
      TRANSCODA_PORT: String(port),
      TRANSCODA_CONFIG_DIR: join(dir, 'config'),
      TRANSCODA_TRANSCODE_DIR: join(dir, 'transcode'),
      TRANSCODA_PLUGIN_RUN_DIR: join(dir, 'run'),
      TRANSCODA_WEB_DIR: join(ROOT, 'apps/web/dist'),
      TRANSCODA_UPDATE_CHECK: 'false',
      TRANSCODA_PLUGIN_CATALOG_KEY: 'none',
      TRANSCODA_PLUGIN_CATALOG_URL: `http://127.0.0.1:${port}/no-catalog`,
      TRANSCODA_PLUGIN_BLOCKLIST_URL: `http://127.0.0.1:${port}/no-blocklist`,
      ...env,
    },
  });
}

// Two more servers for the single sign-on flow (6-sso.e2e.ts), each with its own empty config
// folder and no media, signing in through the fake provider on loopback: one signs out at the
// provider too (`idp`), one only here (`local`). The main server has no single sign-on, so the
// other flows and the screenshots are as before.
const ssoUrl = (port) => `http://localhost:${port}`;
const issuer = startFakeIssuer(Object.values(SSO_SERVERS).map(ssoUrl));
const servers = [serve(PORT, WORK)];
for (const [logout, port] of Object.entries(SSO_SERVERS)) {
  const dir = join(WORK, `sso-${logout}`);
  for (const d of ['config', 'transcode', 'run']) await mkdir(join(dir, d), { recursive: true });
  servers.push(
    serve(port, dir, {
      TRANSCODA_PUBLIC_URL: ssoUrl(port),
      TRANSCODA_OIDC_ISSUER: ISSUER,
      TRANSCODA_OIDC_CLIENT_ID: CLIENT_ID,
      TRANSCODA_OIDC_CLIENT_SECRET: CLIENT_SECRET,
      TRANSCODA_OIDC_NAME: 'Example SSO',
      TRANSCODA_OIDC_ROLE_MAP: 'admin=tc-admins',
      TRANSCODA_OIDC_AUTO_CREATE: 'true',
      TRANSCODA_OIDC_LOGOUT: logout,
    }),
  );
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const s of servers) s.kill(sig);
    issuer.close();
  });
}
// Any server ending ends the run.
for (const s of servers) {
  s.on('exit', (code) => {
    for (const other of servers) if (other !== s) other.kill('SIGTERM');
    issuer.close();
    process.exit(code ?? 0);
  });
}
