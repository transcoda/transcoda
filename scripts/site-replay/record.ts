// Records the runs the website replays (apps/web/src/site/replay.json): four examples (Save space,
// as the example ships, and the three in ./examples.ts), each run for real on three small
// generated clips named after public-domain titles.
//   pnpm site:replay          # in e2e/Dockerfile's container (scripts/e2e-docker.sh --site-replay)
// Inside that container (or with `pnpm build` done and ffmpeg with libx264 and libx265 on PATH):
// `pnpm exec tsx scripts/site-replay/record.ts`.
//
// A throwaway server on its own port and folder (never a running one). Each clip is queued on its
// own and waited for; then its job (`jobs.get`) is kept: the walk, the trace and the final state.
// Check for damage's Notify webhook posts to a listener this script runs on the next port.
// The site shows other sizes than these few-second clips have (apps/web/src/site/replay.ts).
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Example, examples, HOOK_PATH } from './examples.ts';
import { asLibraryInput, type ShownLibrary } from './library-input.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = Number(process.env.SITE_REPLAY_PORT ?? 4184);
const BASE = `http://127.0.0.1:${PORT}`;
/** Where Notify webhook posts while recording, and the origin the replay names instead (the job
 * shows the address redacted to its origin). */
const HOOK_ORIGIN = `http://127.0.0.1:${PORT + 1}`;
const HOOK_URL = `${HOOK_ORIGIN}${HOOK_PATH}`;
const SHOWN_HOOK_ORIGIN = 'https://chat.example';
const OUT = join(ROOT, 'apps/web/src/site/replay.json');
const ADMIN = { username: 'admin', password: 'site-replay-password-not-secret' };
/** Where the library sits in the replay's paths, like a real install's. */
const SHOWN_MEDIA = '/media';

const FINAL = new Set([
  'done',
  'nothing_to_do',
  'kept_original',
  'failed',
  'cancelled',
  'dry_run',
  'skipped',
  'already_processed',
]);

function log(message: string) {
  process.stdout.write(`site-replay: ${message}\n`);
}

const exited = (p: ChildProcess) => p.exitCode !== null || p.signalCode !== null;

/** The server this script started, once it has. */
let child: ChildProcess | null = null;

async function waitFor<T>(what: string, check: () => Promise<T | null>, seconds = 600): Promise<T> {
  for (let i = 0; i < seconds * 2; i++) {
    // Only the server this script started may answer.
    if (child && exited(child)) throw new Error(`the server exited while waiting for ${what}`);
    const value = await check().catch(() => null);
    if (value !== null) return value;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${what}`);
}

let csrf = '';
let cookie = '';
async function api<T = unknown>(method: string, path: string, data?: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: {
      origin: BASE,
      'content-type': 'application/json',
      ...(csrf && { 'x-csrf-token': csrf }),
      ...(cookie && { cookie }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const set = res.headers.getSetCookie();
  if (set.length > 0) cookie = set.map((c) => c.split(';')[0]).join('; ');
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Whether something already answers on `port` (a server this script did not start). */
async function portTaken(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

function startServer(): ChildProcess {
  return spawn(process.execPath, ['dist/main.js'], {
    cwd: join(ROOT, 'apps/server'),
    stdio: ['ignore', 'ignore', process.env.SITE_REPLAY_DEBUG ? 'inherit' : 'ignore'],
    env: {
      ...process.env,
      TRANSCODA_PORT: String(PORT),
      TRANSCODA_CONFIG_DIR: join(WORK, 'config'),
      TRANSCODA_TRANSCODE_DIR: join(WORK, 'transcode'),
      TRANSCODA_PLUGIN_RUN_DIR: join(WORK, 'run'),
      TRANSCODA_WEB_DIR: join(ROOT, 'apps/web/dist'),
      TRANSCODA_UPDATE_CHECK: 'false',
      TRANSCODA_PLUGIN_CATALOG_KEY: 'none',
      TRANSCODA_PLUGIN_CATALOG_URL: `http://127.0.0.1:${PORT}/no-catalog`,
      TRANSCODA_PLUGIN_BLOCKLIST_URL: `http://127.0.0.1:${PORT}/no-blocklist`,
    },
  });
}

/**
 * The replay as the site shows it: SHOWN_MEDIA for the folder the clips were made in, and
 * SHOWN_HOOK_ORIGIN for the listener's, in every string of `value`.
 */
function shown<T>(value: T, media: string): string {
  return JSON.stringify(value, null, 2)
    .replaceAll(media, SHOWN_MEDIA)
    .replaceAll(HOOK_ORIGIN, SHOWN_HOOK_ORIGIN);
}

if (!existsSync(join(ROOT, 'apps/server/dist/main.js'))) {
  console.error('missing apps/server/dist/main.js: run `pnpm build` first');
  process.exit(1);
}

for (const port of [PORT, PORT + 1]) {
  if (await portTaken(port)) {
    console.error(`port ${port} is in use: stop what runs there, or set SITE_REPLAY_PORT`);
    process.exit(1);
  }
}
interface JobDetail {
  state: string;
  path: unknown[];
  trace: unknown[];
  graph: unknown;
}

/** Each example's clips, made before the server starts. */
const files = new Map<Example, string[]>();

/** Runs one example's clips, one after the other; each job as jobs.get gives it. */
async function record(example: Example, workflowId: string) {
  const jobs: (JobDetail & { title: string })[] = [];
  for (const [i, file] of (files.get(example) ?? []).entries()) {
    const title = example.clips[i]?.title ?? '';
    await api('POST', '/jobs', { path: file, workflowId, fileOnly: true });
    const id = await waitFor(`the job for ${title}`, async () => {
      const list = await api<{ jobs: { id: string; state: string; filePath: string }[] }>(
        'GET',
        '/jobs?limit=50',
      );
      const job = list.jobs.find((j) => j.filePath === file);
      return job && FINAL.has(job.state) ? job.id : null;
    });
    const detail = await api<JobDetail>('GET', `/jobs/${id}`);
    log(`${example.name} · ${title}: ${detail.state}`);
    jobs.push({ ...detail, title });
  }
  // Anything else (a failed encode) keeps the last good recording.
  const wrong = jobs.filter((job, i) => job.state !== example.expected[i]);
  if (wrong.length > 0) {
    const states = wrong.map((j) => `${j.title}: ${j.state}`).join('; ');
    throw new Error(`not written, unexpected states in ${example.name}: ${states}`);
  }
  // Shown starting from the example's library (library-input.ts).
  return asLibraryInput(
    {
      id: example.id,
      graph: jobs[0]?.graph as { nodes: { id: string; type: string }[] },
      jobs: jobs.map(({ title, state, path, trace }) => ({
        title,
        state,
        path,
        trace: trace as { nodeId: string; reason: string }[],
      })),
    },
    example.library,
  );
}

// Notify webhook's listener: it answers every request, so the job gets no warning. Only the
// webhook's own posts count.
let hooks = 0;
const hook = createServer((req, res) => {
  if (req.method === 'POST' && req.url === HOOK_PATH) hooks++;
  req.resume();
  req.on('end', () => res.writeHead(204).end());
});

// A new folder for each run, removed at the end (even when a clip fails): nothing the script did
// not make is touched.
const WORK = await mkdtemp(join(tmpdir(), 'transcoda-site-replay-'));
let server: ChildProcess | null = null;
try {
  for (const d of ['config', 'transcode', 'run', 'media/Movies']) {
    await mkdir(join(WORK, d), { recursive: true });
  }
  const media = await realpath(join(WORK, 'media'));
  const old = new Date(Date.now() - 24 * 3600_000);
  const saveSpaceGraph = JSON.parse(
    await readFile(join(ROOT, 'examples/workflows/save-space.json'), 'utf8'),
  ) as Example['graph'];
  const EXAMPLES = examples(saveSpaceGraph, HOOK_URL);
  for (const example of EXAMPLES) {
    const made: string[] = [];
    for (const clip of example.clips) {
      const folder = join(media, 'Movies', clip.title);
      await mkdir(folder, { recursive: true });
      const file = join(folder, `${clip.title}.mkv`);
      await clip.make(file);
      // Old enough to have settled, with the subtitle files next to it.
      for (const name of await readdir(folder)) await utimes(join(folder, name), old, old);
      made.push(file);
    }
    files.set(example, made);
  }

  await new Promise<void>((resolve) => hook.listen(PORT + 1, '127.0.0.1', resolve));
  server = startServer();
  child = server;
  await waitFor('the server', async () =>
    (await fetch(`${BASE}/api/v1/system/health`)).ok ? true : null,
  );
  await api('POST', '/auth/setup', ADMIN);
  const me = await api<{ csrfToken?: string }>('GET', '/auth/me');
  csrf = me.csrfToken ?? '';
  await api('POST', '/libraries', {
    name: 'Movies',
    path: join(media, 'Movies'),
    watchFolder: false,
  });
  const recorded = [];
  for (const example of EXAMPLES) {
    const { id: workflowId } = await api<{ id: string }>('POST', '/workflows', {
      name: example.name,
      kind: 'workflow',
      graph: example.graph,
    });
    await api('POST', `/workflows/${workflowId}/activate`, { version: 1, confirm: true });
    recorded.push(await record(example, workflowId));
  }
  // One damaged file, one post.
  if (hooks !== 1) throw new Error(`not written: Notify webhook was called ${hooks} times, not 1`);
  // Written and formatted beside the replay, then moved over it: a failed format leaves the last
  // good replay in place. In the repo's JSON style, so `pnpm check` passes on it as written.
  const draft = `${OUT}.draft.json`;
  try {
    const libraries = new Map<string, ShownLibrary>(EXAMPLES.map((e) => [e.library.id, e.library]));
    await writeFile(
      draft,
      `${shown({ libraries: [...libraries.values()], examples: recorded }, media)}\n`,
    );
    execFileSync('pnpm', ['exec', 'biome', 'format', '--write', draft], {
      cwd: ROOT,
      stdio: 'ignore',
    });
    await rename(draft, OUT);
  } finally {
    await rm(draft, { force: true });
  }
  log(`wrote ${OUT.slice(ROOT.length)}`);
} finally {
  if (hook.listening) hook.close();
  const started = server;
  if (started && !exited(started)) {
    const done = new Promise((resolve) => started.once('exit', resolve));
    started.kill('SIGTERM');
    await done;
  }
  await rm(WORK, { recursive: true, force: true });
}
