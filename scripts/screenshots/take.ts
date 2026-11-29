/// <reference lib="dom" />
// The README and website screenshots (docs/images/*.png), made the same way every time:
//   pnpm screenshots          # in e2e/Dockerfile's container, as CI renders (scripts/e2e-docker.sh)
// Inside that container (or with `pnpm build && pnpm fixtures` done): `pnpm exec tsx scripts/screenshots/take.ts`.
//
// A throwaway server on its own port and folder (never a running one), filled with an invented
// showcase library: a few real encodes of the tiny `pnpm fixtures` files give the jobs a genuine
// plan and trace, then apps/server/scripts/showcase-seed.ts turns them into multi-GB 4K movies and
// adds a week of history through the server's repositories. The server's and the browser's
// clocks start at SHOWCASE_NOW, so dates and charts are the same on every run. Dark mode only,
// 1440×900 at 2× scale. See docs/dev/testing.md, "README screenshots".
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type APIRequestContext,
  type Browser,
  chromium,
  type Page,
  request,
} from '@playwright/test';

/** What this script uses from the seed, which lives with the server's code it writes through. */
interface RealJobs {
  replaced: string;
  nothingToDo: string;
  failed: string;
  dryRun: string;
  approval: string;
  qualityGate: string;
  subtitles: string;
}
interface ShowcaseIds {
  libraries: { movies: string; shows: string };
  workflows: {
    saveSpace: string;
    shows: string;
    approval: string;
    quality: string;
    subtitles: string;
  };
  realJobs: RealJobs;
}
interface Seed {
  SHOWCASE_NOW: string;
  showcaseFolders(
    media: string,
  ): { folder: string; poster: { path: string; title: string; colour: string } | null }[];
  seedShowcase(dbFile: string, media: string, ids: ShowcaseIds): void;
}
// Loaded by a computed path, so this project's type check stays out of the server's sources.
const SEED_MODULE = new URL('../../apps/server/scripts/showcase-seed.ts', import.meta.url).href;
const { SHOWCASE_NOW, showcaseFolders, seedShowcase } = (await import(SEED_MODULE)) as Seed;

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURES = join(ROOT, '.local', 'fixtures');
/** A fixed path: the job pages name the library folder in the command line they fold away. */
const WORK = process.env.SHOWCASE_WORK ?? '/tmp/transcoda-showcase';
const PORT = Number(process.env.SHOWCASE_PORT ?? 4183);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = join(ROOT, 'docs', 'images');
/** `--highlights`: the release highlights' screenshots too, into .changes/images (.changes/README.md). */
const HIGHLIGHTS = process.argv.includes('--highlights');
const HIGHLIGHTS_OUT = join(ROOT, '.changes', 'images');
const ADMIN = { username: 'admin', password: 'showcase-password-not-secret' };
/** Set once the folder exists: the server stores real paths (on macOS /tmp is /private/tmp). */
let MEDIA = process.env.SHOWCASE_MEDIA ?? join(WORK, 'media');
/** What the browser's clock reads on the job pages: just after the server's start, fixed. */
const BROWSER_NOW = new Date(Date.parse(SHOWCASE_NOW) + 2 * 60_000);
/** When the screenshot server started, by the real clock (its own clock read SHOWCASE_NOW then). */
let serverStartedAt = 0;
/** A little ahead of what the server's clock reads now: what it just did reads "just now". */
const justAfterServerNow = () =>
  new Date(Date.parse(SHOWCASE_NOW) + Date.now() - serverStartedAt + 5_000);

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

/** The few files that really run: each gives its kind of job a genuine plan, trace and log. */
const REAL = {
  replaced: { fixture: 'h264-big.mkv', title: 'The Brass Cartographer (2020)' },
  nothingToDo: { fixture: 'compliant.mkv', title: 'Kestrel Point Rescue (2019)' },
  // Not a video at all: the probe fails with a plain reason.
  failed: { fixture: null, title: 'The Tidewater Clockmaker (2023)' },
  dryRun: { fixture: 'two-defaults-h264.mkv', title: 'Saltwater Parade (2021)' },
  approval: { fixture: 'no-default-audio.mkv', title: 'Northbound Lanterns (2018)' },
  // Save space with a Quality gate before the replace: its step shows the VMAF it measured.
  qualityGate: { fixture: 'two-defaults-h264.mkv', title: 'The Velvet Signal Hour (2015)' },
  // Only subtitle files written: the video is left as it is.
  subtitles: { fixture: 'no-default-sub.mkv', title: 'Kettle Island Radio (2019)' },
} as const;
type RealKind = keyof typeof REAL;

const moviePath = (title: string) => join(MEDIA, 'Movies', title, `${title}.mkv`);

function log(message: string) {
  process.stdout.write(`screenshots: ${message}\n`);
}

function startServer(): ChildProcess {
  return spawn(
    process.execPath,
    ['--import', join(ROOT, 'scripts/screenshots/clock.mjs'), 'dist/main.js'],
    {
      cwd: join(ROOT, 'apps/server'),
      stdio: ['ignore', 'ignore', process.env.SHOWCASE_DEBUG ? 'inherit' : 'ignore'],
      env: {
        ...process.env,
        TZ: 'UTC',
        SHOWCASE_NOW,
        TRANSCODA_PORT: String(PORT),
        TRANSCODA_CONFIG_DIR: join(WORK, 'config'),
        TRANSCODA_TRANSCODE_DIR: join(WORK, 'transcode'),
        TRANSCODA_PLUGIN_RUN_DIR: join(WORK, 'run'),
        TRANSCODA_WEB_DIR: join(ROOT, 'apps/web/dist'),
        TRANSCODA_UPDATE_CHECK: 'false',
        // The Plugins page shows the official catalog: the one thing fetched from the network.
      },
    },
  );
}

async function stopServer(server: ChildProcess) {
  if (server.exitCode !== null) return;
  const exited = new Promise((resolve) => server.once('exit', resolve));
  server.kill('SIGTERM');
  await exited;
}

async function waitFor<T>(
  what: string | (() => string),
  check: () => Promise<T | null>,
  seconds = 300,
): Promise<T> {
  for (let i = 0; i < seconds * 2; i++) {
    const value = await check().catch(() => null);
    if (value !== null) return value;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${typeof what === 'string' ? what : what()}`);
}

const healthy = () =>
  waitFor('the server', async () =>
    (await fetch(`${BASE}/api/v1/system/health`)).ok ? true : null,
  );

/** A throwaway client: callers name the shape they read, and the contract checks the server side. */
async function api<T = unknown>(
  ctx: APIRequestContext,
  method: string,
  path: string,
  data?: unknown,
): Promise<T> {
  const me = await ctx.get('/api/v1/auth/me');
  const body = me.ok() ? ((await me.json()) as { csrfToken?: unknown }) : {};
  const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : '';
  const res = await ctx.fetch(`/api/v1${path}`, {
    method,
    headers: { 'x-csrf-token': csrf, origin: BASE },
    ...(data === undefined ? {} : { data }),
  });
  if (!res.ok()) throw new Error(`${method} ${path}: ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Posters of solid colour with the invented title on them: no artwork. */
async function posters(list: { path: string; title: string; colour: string }[]) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 600 } });
    for (const p of list) {
      const title = p.title.replace(/[<>&]/g, '');
      await page.setContent(
        `<body style="margin:0;width:400px;height:600px;background:${p.colour};font:700 44px/1.15 sans-serif;color:#fffe;display:flex;flex-direction:column;justify-content:flex-end;padding:40px;box-sizing:border-box"><div style="width:56px;height:6px;background:#fffb;margin-bottom:24px"></div>${title}</body>`,
      );
      await page.screenshot({ path: p.path, type: 'jpeg', quality: 85 });
    }
  } finally {
    await browser.close();
  }
}

/** The folders, their posters and the few real files. */
async function layOut(): Promise<Record<RealKind, string>> {
  await rm(WORK, { recursive: true, force: true });
  for (const d of ['config', 'transcode', 'run']) await mkdir(join(WORK, d), { recursive: true });
  // Emptied, not removed: in the container it is a mount point.
  await mkdir(MEDIA, { recursive: true });
  for (const name of await readdir(MEDIA)) await rm(join(MEDIA, name), { recursive: true });
  MEDIA = await realpath(MEDIA);
  const folders = showcaseFolders(MEDIA);
  for (const f of folders) await mkdir(f.folder, { recursive: true });
  await posters(folders.flatMap((f) => (f.poster ? [f.poster] : [])));
  // Older than the library's settle window, by the server's clock.
  const old = new Date(Date.parse(SHOWCASE_NOW) - 60 * 86_400_000);
  const real = {} as Record<RealKind, string>;
  for (const [kind, spec] of Object.entries(REAL) as [RealKind, (typeof REAL)[RealKind]][]) {
    const dest = moviePath(spec.title);
    if (spec.fixture === null)
      await writeFile(dest, Buffer.alloc(64 * 1024, 'unfinished download '));
    else await copyFile(join(FIXTURES, spec.fixture), dest);
    await utimes(dest, old, old);
    real[kind] = dest;
  }
  return real;
}

const example = async () =>
  JSON.parse(await readFile(join(ROOT, 'examples/workflows/save-space.json'), 'utf8'));

/**
 * "Never increase bitrate" off: with it on, every encode is capped at its own source's bitrate,
 * which Likely savings counts as a setting, so no two files are of one kind (#392).
 */
function neverAboveSource(graph: { nodes: { type: string; settings: Record<string, unknown> }[] }) {
  for (const n of graph.nodes) {
    if (n.type === 'core:encode-video') n.settings.neverIncreaseBitrate = false;
  }
}

/** Save space, as the example ships, fed by a library. */
async function saveSpaceGraph(libraryId: string) {
  const graph = await example();
  const input = graph.nodes.find((n: { id: string }) => n.id === 'input');
  input.type = 'core:input-library';
  input.settings = { libraryId };
  neverAboveSource(graph);
  return graph;
}

/** The same, from a manual input, with an Approval step before the replace. */
async function approvalGraph() {
  const graph = await example();
  graph.groups = [];
  neverAboveSource(graph);
  const replace = graph.nodes.find((n: { id: string }) => n.id === 'replace');
  graph.nodes.push({
    id: 'approval',
    type: 'core:approval',
    typeVersion: 1,
    settings: { expireAfterDays: 7 },
    position: { ...replace.position },
  });
  replace.position = { x: replace.position.x + 240, y: replace.position.y };
  const edge = graph.edges.find((e: { id: string }) => e.id === 'gate-replace');
  edge.to = { node: 'approval', port: 'file' };
  graph.edges.push({
    id: 'approval-replace',
    from: { node: 'approval', port: 'pass' },
    to: { node: 'replace', port: 'file' },
  });
  return graph;
}

/**
 * Save space, from a manual input, with a Quality gate between the Size gate and the replace.
 * Encode video also has its picture settings on, as the release highlights show them.
 */
async function qualityGraph() {
  const graph = await example();
  graph.groups = [];
  neverAboveSource(graph);
  for (const n of graph.nodes) {
    if (n.type === 'core:encode-video')
      Object.assign(n.settings, { maxResolution: '1080p', deinterlace: 'auto', crop: 'auto' });
  }
  const replace = graph.nodes.find((n: { id: string }) => n.id === 'replace');
  graph.nodes.push({
    id: 'quality',
    type: 'core:quality-gate',
    typeVersion: 1,
    settings: { minVmaf: 93, measure: 'sampled' },
    position: { ...replace.position },
  });
  replace.position = { x: replace.position.x + 240, y: replace.position.y };
  const edge = graph.edges.find((e: { id: string }) => e.id === 'gate-replace');
  edge.to = { node: 'quality', port: 'file' };
  graph.edges.push({
    id: 'quality-replace',
    from: { node: 'quality', port: 'pass' },
    to: { node: 'replace', port: 'file' },
  });
  return graph;
}

/** Subtitle tracks written as files next to the video, which stays as it is. */
function subtitlesGraph() {
  const node = (id: string, type: string, x: number, settings: Record<string, unknown> = {}) => ({
    id,
    type,
    typeVersion: 1,
    settings,
    position: { x, y: 0 },
  });
  const edge = (from: string, to: string, port = 'file') => ({
    id: `${from}-${to}`,
    from: { node: from, port },
    to: { node: to, port: 'file' },
  });
  return {
    formatVersion: 2,
    kind: 'workflow',
    nodes: [
      node('input', 'core:input-manual', 0),
      node('extract', 'core:extract-subtitles', 240),
      node('render', 'core:render', 480),
      node('replace', 'core:replace-original', 720),
    ],
    edges: [edge('input', 'extract'), edge('extract', 'render'), edge('render', 'replace', 'done')],
    groups: [],
  };
}

/** Phase one: the real jobs, on a server that runs them. */
async function runRealJobs(): Promise<ShowcaseIds> {
  const real = await layOut();
  const server = startServer();
  try {
    await healthy();
    const ctx = await request.newContext({ baseURL: BASE });
    await api(ctx, 'POST', '/auth/setup', ADMIN);
    const lib = async (name: string) =>
      (
        await api<{ id: string }>(ctx, 'POST', '/libraries', {
          name,
          path: join(MEDIA, name),
          watchFolder: false,
        })
      ).id;
    const libraries = { movies: await lib('Movies'), shows: await lib('TV Shows') };
    const workflow = async (name: string, graph: unknown) => {
      const { id } = await api<{ id: string }>(ctx, 'POST', '/workflows', {
        name,
        kind: 'workflow',
        graph,
      });
      await api(ctx, 'POST', `/workflows/${id}/activate`, { version: 1, confirm: true });
      return id;
    };
    const saveSpace = await workflow('Save space', await saveSpaceGraph(libraries.movies));
    const shows = await workflow('Save space for shows', await saveSpaceGraph(libraries.shows));
    const approval = await workflow('Save space, ask first', await approvalGraph());
    const quality = await workflow('Save space, check quality', await qualityGraph());
    const subtitles = await workflow('Subtitle files', subtitlesGraph());

    const queue = (path: string, extra: Record<string, unknown>) =>
      api(ctx, 'POST', '/jobs', { path, ...extra });
    await queue(real.replaced, { fileOnly: true });
    await queue(real.nothingToDo, { fileOnly: true });
    await queue(real.failed, { fileOnly: true });
    await queue(real.dryRun, { dryRun: true, testEncode: true });
    await queue(real.approval, { fileOnly: true, workflowId: approval });
    await queue(real.qualityGate, { fileOnly: true, workflowId: quality });
    await queue(real.subtitles, { fileOnly: true, workflowId: subtitles });

    // Real encodes are slow when the image runs under emulation, so this waits longer.
    let states = 'none yet';
    const jobs = await waitFor(
      () => `the real jobs (${states})`,
      async () => {
        const list = (await api(ctx, 'GET', '/jobs?limit=50')) as {
          jobs: { id: string; state: string; filePath: string; approval: unknown }[];
        };
        states = list.jobs.map((j) => j.state).join(', ');
        if (list.jobs.length < Object.keys(REAL).length) return null;
        return list.jobs.every((j) => FINAL.has(j.state) || j.approval !== null) ? list.jobs : null;
      },
      1200,
    );
    const realJobs = {} as RealJobs;
    for (const kind of Object.keys(REAL) as RealKind[]) {
      const j = jobs.find((x) => x.filePath.endsWith(`/${REAL[kind].title}.mkv`));
      if (!j) throw new Error(`no job for ${kind}`);
      realJobs[kind] = j.id;
    }
    log(`real jobs: ${jobs.map((j) => j.state).join(', ')}`);
    await ctx.dispose();
    return {
      libraries,
      workflows: { saveSpace, shows, approval, quality, subtitles },
      realJobs,
    };
  } finally {
    await stopServer(server);
  }
}

/**
 * Scrolls `target` (or the element before it, with `previous`) to just under the app's top bar,
 * which stays in place.
 */
async function scrollToTop(page: Page, target: ReturnType<Page['locator']>, previous = false) {
  const y = await target.evaluate((el, prev) => {
    const at = (prev ? el.previousElementSibling : el) ?? el;
    const bar = document.querySelector('header')?.getBoundingClientRect().height ?? 0;
    return at.getBoundingClientRect().top + window.scrollY - bar - 24;
  }, previous);
  await page.evaluate((top) => window.scrollTo(0, top), Math.max(0, y));
}

/** Waits for fonts and images, then saves the viewport. */
async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  // Lazy posters below the fold never load; the ones in view must have.
  await page.waitForFunction(() =>
    [...document.images].every(
      (img) => img.complete || img.getBoundingClientRect().top > window.innerHeight,
    ),
  );
  await page.waitForTimeout(500);
  await page.screenshot({
    path: join(OUT, `${name}.png`),
    animations: 'disabled',
    caret: 'hide',
    fullPage: process.env.SHOWCASE_FULL_PAGE === '1',
  });
  log(`wrote docs/images/${name}.png`);
}

async function capture(browser: Browser, ids: ShowcaseIds) {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
    timezoneId: 'UTC',
    locale: 'en-US',
  });
  const page = await context.newPage();
  // Date reads a fixed time; timers still run, so the pages load as usual.
  await page.clock.setFixedTime(BROWSER_NOW);
  try {
    await pages(page, ids);
  } catch (err) {
    // What the page showed when a wait gave up.
    await page
      .screenshot({ path: join(ROOT, '.local', 'screenshots-failure.png') })
      .catch(() => {});
    throw err;
  }
  await context.close();
}

async function pages(page: Page, ids: ShowcaseIds) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN.username);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('navigation', { name: 'Main' }).waitFor();

  // First, while the catalog the server fetched at start is "just" checked.
  await page.clock.setFixedTime(justAfterServerNow());
  await page.goto('/plugins');
  await page.getByRole('heading', { name: 'Plugins', level: 1 }).waitFor();
  await page
    .getByText(/Media servers/)
    .first()
    .waitFor({ timeout: 30_000 });
  await shot(page, 'plugins');
  await page.clock.setFixedTime(BROWSER_NOW);

  // Editor: the Save space example with its note.
  await page.goto(`/workflows/${ids.workflows.saveSpace}`);
  await page.locator('[aria-roledescription="node"]').first().waitFor();
  await shot(page, 'editor');

  await page.goto('/jobs');
  await page.getByRole('table').getByRole('link').first().waitFor();
  await shot(page, 'jobs');

  // The replaced job: its result, Before and after, and the steps; then the path on the graph.
  await page.goto(`/jobs/${ids.realJobs.replaced}`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  // The title, the result and all of Before and after.
  const before = page.getByRole('region', { name: 'Before and after' });
  const bottom = await before.evaluate((el) => el.getBoundingClientRect().bottom + window.scrollY);
  await page.evaluate((y) => window.scrollTo(0, Math.max(0, y)), bottom + 16 - 900);
  await shot(page, 'job');
  const trace = page.getByRole('region', { name: 'Workflow trace' });
  for (let i = 0; i < 3; i++) await trace.getByRole('button', { name: 'Next' }).click();
  await trace.getByRole('heading', { name: /Encode video/, level: 3 }).waitFor();
  await scrollToTop(page, trace);
  await shot(page, 'job-path');

  for (const [name, kind] of [
    ['dry-run', 'dryRun'],
    ['approval', 'approval'],
  ] as const) {
    await page.goto(`/jobs/${ids.realJobs[kind]}`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.getByRole('region', { name: 'Before and after' }).waitFor();
    await shot(page, name);
  }

  // The estimate is made now, by the server's clock.
  await page.clock.setFixedTime(justAfterServerNow());
  await page.goto(`/libraries/${ids.libraries.movies}/stats`);
  await page.getByRole('table', { name: 'Video Codec' }).waitFor();
  const savings = page.getByRole('region', { name: 'Likely savings' });
  await savings.getByRole('button', { name: /^Estimate/ }).click();
  await savings.getByText(/^Estimated /).waitFor({ timeout: 60_000 });
  await shot(page, 'library-stats');

  if (HIGHLIGHTS) await highlights(page, ids);
}

/**
 * A box in page pixels around `from` and `to` (and as wide as `across`), from the top of `from`
 * to the bottom of `to`, padded.
 */
async function box(
  page: Page,
  from: ReturnType<Page['locator']>,
  to: ReturnType<Page['locator']>,
  pad = 24,
  across?: ReturnType<Page['locator']>,
  bottom = pad,
) {
  // Bounding boxes are in the viewport; at the top of the page that is the page.
  await page.evaluate(() => window.scrollTo(0, 0));
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  const c = across ? await across.boundingBox() : b;
  if (!a || !b || !c) throw new Error('nothing to crop to');
  const width = page.viewportSize()?.width ?? 1440;
  const x = Math.max(0, Math.min(a.x, b.x, c.x) - pad);
  const y = Math.max(0, a.y - pad);
  return {
    x,
    y,
    width: Math.min(width, Math.max(a.x + a.width, b.x + b.width, c.x + c.width) + pad) - x,
    height: b.y + b.height + bottom - y,
  };
}

/** A cropped shot for the release highlights, in .changes/images. */
async function cropped(page: Page, name: string, clip: Awaited<ReturnType<typeof box>>) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  await page.screenshot({
    path: join(HIGHLIGHTS_OUT, `${name}.png`),
    animations: 'disabled',
    caret: 'hide',
    fullPage: true,
    clip,
  });
  log(`wrote .changes/images/${name}.png`);
}

/**
 * The release highlights' screenshots (.changes/README.md, "Highlights"), cropped to what each
 * paragraph is about. They are this release's: replace them for the next one.
 */
async function highlights(page: Page, ids: ShowcaseIds) {
  await mkdir(HIGHLIGHTS_OUT, { recursive: true });
  await page.clock.setFixedTime(BROWSER_NOW);

  // The Quality gate: the job's steps, with the VMAF it measured.
  await page.goto(`/jobs/${ids.realJobs.qualityGate}`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  const steps = page.locator('section.job-steps');
  await steps.getByText(/scored VMAF/).waitFor();
  await cropped(page, 'quality-gate', await box(page, steps, steps, 0));

  // Subtitle files: the job's title and its result.
  await page.goto(`/jobs/${ids.realJobs.subtitles}`);
  await page.getByRole('heading', { level: 1 }).waitFor();
  const result = page.locator('section.job-result');
  await result.waitFor();
  await cropped(
    page,
    'subtitle-files',
    await box(page, page.getByRole('navigation', { name: /breadcrumb/i }), result),
  );

  // Encode video's picture settings, in the editor's inspector (tall enough to show them all).
  await page.setViewportSize({ width: 1440, height: 1500 });
  await page.goto(`/workflows/${ids.workflows.quality}`);
  await page.locator('[aria-roledescription="node"]', { hasText: 'Encode video' }).first().click();
  const maxRes = page.getByText('Max resolution', { exact: true });
  await maxRes.waitFor();
  const cropHelp = page.getByText(/finds them in a few short samples/i);
  await cropped(page, 'encode-video-picture', await box(page, maxRes, cropHelp, 16));
  await page.setViewportSize({ width: 1440, height: 900 });

  // Statistics: the totals and the likely saving.
  await page.clock.setFixedTime(justAfterServerNow());
  await page.goto(`/libraries/${ids.libraries.movies}/stats`);
  const savings = page.getByRole('region', { name: 'Likely savings' });
  await savings.getByRole('button', { name: /^Estimate/ }).click();
  const estimate = savings.getByText(/^if Save space/);
  await estimate.waitFor({ timeout: 60_000 });
  const title = page.getByRole('heading', { name: 'Statistics', level: 1 });
  await cropped(page, 'library-statistics', await box(page, title, estimate, 24, savings, 10));
}

for (const need of [join(FIXTURES, 'manifest.json'), join(ROOT, 'apps/server/dist/main.js')]) {
  if (!existsSync(need)) {
    console.error(`missing ${need}: run \`pnpm build\` and \`pnpm fixtures\` first`);
    process.exit(1);
  }
}

const ids = await runRealJobs();
log('seeding the showcase library');
seedShowcase(join(WORK, 'config', 'transcoda.sqlite'), MEDIA, ids);
if (process.env.SHOWCASE_STOP === 'seed') process.exit(0);
const server = startServer();
serverStartedAt = Date.now();
try {
  await healthy();
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    await capture(browser, ids);
  } finally {
    await browser.close();
  }
} finally {
  await stopServer(server);
}
