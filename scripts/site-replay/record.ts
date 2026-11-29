// Records the run the website replays (apps/web/src/site/replay.json): Save space, as the example
// ships, run for real on three small generated clips named after public-domain titles.
//   pnpm site:replay          # in e2e/Dockerfile's container (scripts/e2e-docker.sh --site-replay)
// Inside that container (or with `pnpm build` done and ffmpeg with libx264 and libx265 on PATH):
// `pnpm exec tsx scripts/site-replay/record.ts`.
//
// A throwaway server on its own port and folder (never a running one). Each clip is queued on its
// own and waited for; then its job (`jobs.get`) is kept: the walk, the trace and the final state.
// The site shows other sizes than these few-second clips have (apps/web/src/site/replay.ts).
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = Number(process.env.SITE_REPLAY_PORT ?? 4184);
const BASE = `http://127.0.0.1:${PORT}`;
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

const TESTSRC = ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=3'];
const SINE = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3'];
const AUDIO = ['-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '32k', '-ac', '1'];

/** The three files, in the order the site plays them, and how each is made. */
const CLIPS = [
  {
    // Oversized H.264: HEVC shrinks it well past the gate's 15 %, so the original is replaced.
    title: 'Night of the Living Dead (1968)',
    video: ['-c:v', 'libx264', '-crf', '10', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
  },
  {
    // Already HEVC: "Already HEVC?" takes Yes, which leads nowhere.
    title: 'Flash Gordon (1954) S01E01',
    video: [
      '-c:v',
      'libx265',
      '-crf',
      '28',
      '-pix_fmt',
      'yuv420p',
      '-x265-params',
      'log-level=error',
    ],
  },
  {
    // H.264 that is already lean: HEVC at the example's quality saves too little, the gate says No.
    title: 'His Girl Friday (1940)',
    video: ['-c:v', 'libx264', '-crf', '22', '-preset', 'medium', '-pix_fmt', 'yuv420p'],
  },
] as const;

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

/** Whether something already answers on PORT (a server this script did not start). */
async function portTaken(): Promise<boolean> {
  try {
    await fetch(`${BASE}/api/v1/system/health`, { signal: AbortSignal.timeout(2000) });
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

/** Swaps the folder the clips were made in for SHOWN_MEDIA, in every string of `value`. */
function shownPaths<T>(value: T, media: string): T {
  return JSON.parse(JSON.stringify(value).replaceAll(media, SHOWN_MEDIA)) as T;
}

if (!existsSync(join(ROOT, 'apps/server/dist/main.js'))) {
  console.error('missing apps/server/dist/main.js: run `pnpm build` first');
  process.exit(1);
}

if (await portTaken()) {
  console.error(`port ${PORT} is in use: stop what runs there, or set SITE_REPLAY_PORT`);
  process.exit(1);
}
// A new folder for each run, removed at the end: nothing the script did not make is touched.
const WORK = await mkdtemp(join(tmpdir(), 'transcoda-site-replay-'));
for (const d of ['config', 'transcode', 'run', 'media/Movies']) {
  await mkdir(join(WORK, d), { recursive: true });
}
const media = await realpath(join(WORK, 'media'));
const old = new Date(Date.now() - 24 * 3600_000);
const files: string[] = [];
for (const clip of CLIPS) {
  const folder = join(media, 'Movies', clip.title);
  await mkdir(folder, { recursive: true });
  const file = join(folder, `${clip.title}.mkv`);
  await run('ffmpeg', ['-v', 'error', '-y', ...TESTSRC, ...SINE, ...AUDIO, ...clip.video, file]);
  await utimes(file, old, old);
  files.push(file);
}

const server = startServer();
child = server;
try {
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
  const graph = JSON.parse(
    await readFile(join(ROOT, 'examples/workflows/save-space.json'), 'utf8'),
  ) as { nodes: unknown[]; edges: unknown[]; groups?: unknown[] };
  const { id: workflowId } = await api<{ id: string }>('POST', '/workflows', {
    name: 'Save space',
    kind: 'workflow',
    graph,
  });
  await api('POST', `/workflows/${workflowId}/activate`, { version: 1, confirm: true });

  const jobs = [];
  for (const [i, file] of files.entries()) {
    await api('POST', '/jobs', { path: file, workflowId, fileOnly: true });
    const id = await waitFor(`the job for ${CLIPS[i]?.title}`, async () => {
      const list = await api<{ jobs: { id: string; state: string; filePath: string }[] }>(
        'GET',
        '/jobs?limit=50',
      );
      const job = list.jobs.find((j) => j.filePath === file);
      return job && FINAL.has(job.state) ? job.id : null;
    });
    const detail = await api<{
      state: string;
      path: unknown[];
      trace: unknown[];
      graph: unknown;
      progress: unknown;
    }>('GET', `/jobs/${id}`);
    log(`${CLIPS[i]?.title}: ${detail.state}`);
    jobs.push({ title: CLIPS[i]?.title, detail });
  }
  // Anything else (a failed encode) keeps the last good recording.
  const expected = ['done', 'nothing_to_do', 'kept_original'];
  const wrong = jobs.filter((job, i) => job.detail.state !== expected[i]);
  if (wrong.length > 0) {
    throw new Error(
      `not written, unexpected states: ${wrong.map((j) => `${j.title}: ${j.detail.state}`).join('; ')}`,
    );
  }
  const first = jobs[0]?.detail;
  const replay = {
    graph: first?.graph,
    jobs: jobs.map(({ title, detail }) => ({
      title,
      state: detail.state,
      path: detail.path,
      trace: detail.trace,
    })),
  };
  await writeFile(OUT, `${JSON.stringify(shownPaths(replay, media), null, 2)}\n`);
  log(`wrote ${OUT.slice(ROOT.length)}`);
} finally {
  if (!exited(server)) {
    const done = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    await done;
  }
  await rm(WORK, { recursive: true, force: true });
}
