// `dev`: rebuilds the plugin on every save (tsdown --watch) and puts each new bundle into the
// plugin developer-mode folder (TRANSCODA_PLUGIN_DEV_DIR), where a running Transcoda reloads it.
// Each new bundle is linted; with a server URL and an API token, it also says whether Transcoda
// loaded it, or why not (`plugins.list` → `development.refused`). Rules: docs/plugin-sdk.md.
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { type LintResult, lintBundle } from './lint.ts';

/** How often `dist/` is looked at; a bundle is taken once it has not changed for one look. */
export const DEV_LOOK_MS = 300;

export interface DevSyncOptions {
  /** The plugin project (its `dist/` holds the build). */
  project: string;
  /** The developer-mode folder. */
  folder: string;
  out: (line: string) => void;
  lint?: ((file: string) => Promise<LintResult>) | undefined;
}

/** What one look did: nothing, or a new bundle (copied, unless Transcoda reads `dist/` itself). */
export type DevSyncEvent = {
  name: string;
  version: string | null;
  /** The bundle's path relative to the folder, as Transcoda's refusals name it. */
  file: string;
  copied: boolean;
};

/** Takes each new build from `dist/` into the folder. Call `look()` on a timer. */
export class DevSync {
  private lastStamp: string | null = null;
  private doneStamp: string | null = null;
  private lastHash: string | null = null;
  private target: string | null = null;
  private inPlace: boolean | null = null;

  private readonly opts: DevSyncOptions;

  constructor(opts: DevSyncOptions) {
    this.opts = opts;
  }

  /** Whether Transcoda reads this project's `dist/` itself (the project sits in the folder). */
  async readsInPlace(): Promise<boolean> {
    if (this.inPlace === null) {
      const [parent, folder] = await Promise.all([
        realpath(dirname(resolve(this.opts.project))),
        realpath(resolve(this.opts.folder)),
      ]);
      this.inPlace = parent === folder;
    }
    return this.inPlace;
  }

  async look(): Promise<DevSyncEvent | null> {
    const dist = join(this.opts.project, 'dist');
    const names = (await readdir(dist).catch(() => [] as string[])).filter((n) =>
      n.endsWith('.js'),
    );
    let newest: { path: string; stamp: string; mtime: number } | null = null;
    for (const n of names) {
      const st = await stat(join(dist, n)).catch(() => null);
      if (st === null || !st.isFile()) continue;
      if (newest === null || st.mtimeMs > newest.mtime) {
        newest = { path: join(dist, n), stamp: `${n}:${st.size}:${st.mtimeMs}`, mtime: st.mtimeMs };
      }
    }
    if (newest === null) return null;
    // Wait until the file has held still for one look: tsdown may still be writing it.
    if (newest.stamp !== this.lastStamp) {
      this.lastStamp = newest.stamp;
      return null;
    }
    if (newest.stamp === this.doneStamp) return null;
    this.doneStamp = newest.stamp;
    const bytes = await readFile(newest.path);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash === this.lastHash) return null;
    this.lastHash = hash;

    const result = await (this.opts.lint ?? lintBundle)(newest.path);
    for (const p of result.problems) this.opts.out(`lint: ${p}`);
    const name = result.plugin?.name ?? basename(newest.path, '.js');
    if (await this.readsInPlace()) {
      const file = `${basename(this.opts.project)}/dist/${basename(newest.path)}`;
      this.opts.out(`built ${file}; Transcoda reads it from the project`);
      return { name, version: result.plugin?.version ?? null, file, copied: false };
    }
    const target = join(this.opts.folder, `${name}.js`);
    // Written beside it and renamed, so Transcoda never reads half a bundle. The temporary name
    // does not end in .js, so the folder's scan skips it.
    const temporary = join(this.opts.folder, `.${name}.js.${process.pid}.tmp`);
    await writeFile(temporary, bytes);
    await rename(temporary, target);
    if (this.target !== null && this.target !== target) await unlink(this.target).catch(() => {});
    this.target = target;
    this.opts.out(`copied ${basename(newest.path)} to ${target}`);
    return { name, version: result.plugin?.version ?? null, file: `${name}.js`, copied: true };
  }
}

interface ServerList {
  plugins: Array<{
    name: string;
    version: string;
    state: string;
    stateReason: string | null;
    development: boolean;
  }>;
  development?: { on: boolean; refused: Array<{ file: string; reason: string }> };
}

/**
 * What Transcoda made of the bundle, from `GET /api/v1/plugins` (a token with the `read` scope):
 * a line, or null while it has not picked the bundle up yet.
 */
export async function serverVerdict(
  server: string,
  token: string,
  event: DevSyncEvent,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const res = await fetchImpl(`${server.replace(/\/+$/, '')}/api/v1/plugins`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  });
  if (!res.ok)
    return `Transcoda answered ${res.status} for the plugin list; check the URL and the token (it needs the read scope)`;
  const list = (await res.json()) as ServerList;
  if (list.development !== undefined && !list.development.on) {
    return 'Transcoda: developer mode is off (Settings → Plugins, with TRANSCODA_PLUGIN_DEV_DIR set)';
  }
  const refused = list.development?.refused.find((r) => r.file === event.file);
  if (refused !== undefined) return `Transcoda did not load ${event.file}: ${refused.reason}`;
  const running = list.plugins.find(
    (p) =>
      p.name === event.name &&
      p.development &&
      (event.version === null || p.version === event.version),
  );
  if (running === undefined) return null;
  const reason = running.stateReason === null ? '' : `: ${running.stateReason}`;
  return `Transcoda loaded ${running.name} ${running.version} (${running.state}${reason})`;
}

export interface DevOptions {
  project: string;
  folder: string | undefined;
  server: string | undefined;
  token: string | undefined;
  /** false: someone else runs the build; only `dist/` is watched. */
  build: boolean;
  out: (line: string) => void;
  err: (line: string) => void;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Asks the server a few times, while it looks at the folder (once a second) and starts the bundle. */
async function report(opts: DevOptions, event: DevSyncEvent, isCurrent: () => boolean) {
  if (opts.server === undefined || opts.token === undefined) return;
  for (let i = 0; i < 8 && isCurrent(); i++) {
    await wait(1500);
    try {
      const verdict = await serverVerdict(opts.server, opts.token, event);
      if (verdict !== null) {
        if (isCurrent()) opts.out(verdict);
        return;
      }
    } catch (e) {
      opts.err(`could not ask Transcoda: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
  }
  if (isCurrent()) opts.out(`Transcoda has not picked up ${event.file} yet`);
}

/** `transcoda-plugin dev`: runs until interrupted; the exit code when it cannot start. */
export async function runDev(opts: DevOptions): Promise<number> {
  if (opts.folder === undefined || opts.folder === '') {
    opts.err(
      'dev needs the developer-mode folder: pass --to <folder> or set TRANSCODA_PLUGIN_DEV_DIR (the folder Transcoda reads, as this machine sees it)',
    );
    return 1;
  }
  if (!existsSync(opts.folder)) {
    opts.err(
      `${opts.folder} does not exist; create it, or pass --to with the folder Transcoda reads`,
    );
    return 1;
  }
  if ((opts.server === undefined) !== (opts.token === undefined)) {
    opts.err('--server and --token go together (or TRANSCODA_URL and TRANSCODA_TOKEN)');
    return 1;
  }
  let child: ChildProcess | null = null;
  if (opts.build) {
    const bin = join(
      opts.project,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'tsdown.cmd' : 'tsdown',
    );
    if (!existsSync(bin)) {
      opts.err(`${bin} not found; run npm install first`);
      return 1;
    }
    child = spawn(bin, ['--watch'], {
      cwd: opts.project,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }
  const sync = new DevSync({ project: opts.project, folder: opts.folder, out: opts.out });
  opts.out(`watching ${join(opts.project, 'dist')}; Ctrl-C stops`);
  let generation = 0;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    sync
      .look()
      .then((event) => {
        if (event === null) return;
        const mine = ++generation;
        void report(opts, event, () => mine === generation);
      })
      .catch((e: unknown) => opts.err(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        busy = false;
      });
  }, DEV_LOOK_MS);
  return new Promise<number>((done) => {
    const stop = (code: number) => {
      clearInterval(timer);
      child?.kill();
      done(code);
    };
    process.once('SIGINT', () => stop(0));
    process.once('SIGTERM', () => stop(0));
    child?.once('exit', (code) => {
      opts.err(`the build stopped (exit ${code ?? 'signal'})`);
      stop(code ?? 1);
    });
  });
}
