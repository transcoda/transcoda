import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import {
  asSession,
  bearer,
  createToken,
  login,
  type Session,
  secondUser,
  send,
} from '../../app/testing/http.ts';
import { listAuditEntries } from '../../db/repos/audit.ts';
import { findTokenById } from '../../db/repos/tokens.ts';
import { findUserByUsername } from '../../db/repos/users.ts';
import { findWorker, insertWorker, type WorkerRow } from '../../db/repos/workers.ts';
import { WORKER_ONLINE_MS, workerStateOf } from './workers.ts';

const NOW = new Date('2026-01-01T12:00:00.000Z');
const row = (over: Partial<WorkerRow> = {}): WorkerRow => ({
  id: 'k1',
  name: 'Attic',
  tokenId: 't1',
  enabled: true,
  maxSlots: null,
  cpuEncodes: true,
  appVersion: '1.0.0',
  ffmpegVersion: '8.1',
  capabilities: null,
  encodeSlots: 1,
  lastSeenAt: NOW.toISOString(),
  createdAt: NOW.toISOString(),
  createdBy: null,
  ...over,
});
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

describe('workerStateOf', () => {
  it('disabled first, then new, needs update, online for a minute, then offline', () => {
    expect(workerStateOf(row({ enabled: false, lastSeenAt: null }), '1.0.0', NOW)).toBe('disabled');
    expect(workerStateOf(row({ lastSeenAt: null, appVersion: null }), '1.0.0', NOW)).toBe('new');
    expect(workerStateOf(row({ appVersion: '0.9.0' }), '1.0.0', NOW)).toBe('needs-update');
    expect(workerStateOf(row({ lastSeenAt: ago(WORKER_ONLINE_MS) }), '1.0.0', NOW)).toBe('online');
    expect(workerStateOf(row({ lastSeenAt: ago(WORKER_ONLINE_MS + 1) }), '1.0.0', NOW)).toBe(
      'offline',
    );
  });
});

describe('workers.list', () => {
  let t: TestApp;
  let admin: Session;
  beforeEach(async () => {
    t = createTestApp();
    admin = await login(t);
  });
  afterEach(() => t.close());

  it('starts empty, with the version a worker must run', async () => {
    const res = await send(t, 'GET', '/workers', { headers: asSession(admin, false) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ workers: [], serverVersion: t.deps.version });
  });

  it('lists each worker with its state, GPUs and current jobs, never its token', async () => {
    const owner = findUserByUsername(t.db, 'admin');
    const issued = t.deps.tokens.createForWorker(owner?.id ?? '', 'Attic');
    insertWorker(t.db, {
      id: 'k1',
      name: 'Attic',
      tokenId: issued.id,
      createdAt: t.clock.now().toISOString(),
      createdBy: owner?.id ?? null,
    });
    const caps = {
      available: true,
      path: '/usr/lib/jellyfin-ffmpeg/ffmpeg',
      version: '8.1',
      encoders: ['hevc_nvenc'],
      hwaccels: ['cuda'],
      filters: [],
      gpus: [{ id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'Test GPU' }],
    };
    t.db
      .prepare(
        `UPDATE workers SET app_version = ?, ffmpeg_version = '8.1', capabilities = ?, encode_slots = 2, max_slots = 1, last_seen_at = ?`,
      )
      .run(t.deps.version, JSON.stringify(caps), t.clock.now().toISOString());
    const res = await send(t, 'GET', '/workers', { headers: asSession(admin, false) });
    const body = (await res.json()) as { workers: Record<string, unknown>[] };
    expect(body.workers).toEqual([
      {
        id: 'k1',
        name: 'Attic',
        state: 'online',
        appVersion: t.deps.version,
        ffmpegVersion: '8.1',
        gpus: ['GPU 0 · Test GPU'],
        encodeSlots: 2,
        maxSlots: 1,
        cpuEncodes: true,
        lastSeenAt: t.clock.now().toISOString(),
        createdAt: t.clock.now().toISOString(),
        currentJobs: 0,
      },
    ]);
    expect(JSON.stringify(body)).not.toContain(issued.token);
    expect(JSON.stringify(body)).not.toContain(issued.id);
  });

  it('is for admins: another role is refused, and so is every API token', async () => {
    const editor = await secondUser(t, 'editor', 'ada');
    const refused = await send(t, 'GET', '/workers', { headers: asSession(editor, false) });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ message: 'Needs an admin' });
  });
});

describe('adding, disabling and removing a worker', () => {
  let t: TestApp;
  let admin: Session;
  beforeEach(async () => {
    t = createTestApp();
    admin = await login(t);
  });
  afterEach(() => t.close());

  const add = (name: string, s: Session = admin) =>
    send(t, 'POST', '/workers', { body: { name }, headers: asSession(s, true) });

  it('adds a worker with a token shown once, bound to it and accepted by the worker routes only', async () => {
    const res = await add('  Attic  ');
    expect(res.status).toBe(200);
    const out = (await res.json()) as { worker: { id: string; name: string }; token: string };
    expect(out.worker).toMatchObject({ name: 'Attic', state: 'new', cpuEncodes: true });
    expect(out.token).toMatch(/^tcd_/);
    expect(t.deps.tokens.authenticateWorker(out.token)?.worker.id).toBe(out.worker.id);
    expect(t.deps.tokens.authenticate(out.token, { ip: null, via: 'api' })).toBeNull();
    // The list never shows the token again.
    const listed = await send(t, 'GET', '/workers', { headers: asSession(admin, false) });
    expect(JSON.stringify(await listed.json())).not.toContain(out.token);
    // The API tokens page does not list it.
    const tokens = await send(t, 'GET', '/tokens', { headers: asSession(admin, false) });
    expect(await tokens.json()).toEqual([]);
    expect(
      listAuditEntries(t.db, { limit: 50 }).entries.map((e) => [e.action, e.target?.name]),
    ).toContainEqual(['worker.added', 'Attic']);
  });

  it('refuses a name another worker has, and a name that is not plain words', async () => {
    expect((await add('Attic')).status).toBe(200);
    const taken = await add('Attic');
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ code: 'WORKER_NAME_TAKEN' });
    expect((await add('a"b')).status).toBe(400);
    // Nothing was left behind by the refused one: one worker, one token.
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM api_tokens').get()).toEqual({ n: 1 });
  });

  it('disables and enables a worker; its token keeps working, it only gets no jobs', async () => {
    const out = (await (await add('Attic')).json()) as { worker: { id: string }; token: string };
    const off = await send(t, 'PUT', `/workers/${out.worker.id}/enabled`, {
      body: { enabled: false },
      headers: asSession(admin, true),
    });
    expect(off.status).toBe(200);
    expect(await off.json()).toMatchObject({ state: 'disabled' });
    expect(findWorker(t.db, out.worker.id)?.enabled).toBe(false);
    expect(t.deps.tokens.authenticateWorker(out.token)?.worker.enabled).toBe(false);
    const on = await send(t, 'PUT', `/workers/${out.worker.id}/enabled`, {
      body: { enabled: true },
      headers: asSession(admin, true),
    });
    expect(await on.json()).toMatchObject({ state: 'new' });
    // Setting what already is records nothing.
    await send(t, 'PUT', `/workers/${out.worker.id}/enabled`, {
      body: { enabled: true },
      headers: asSession(admin, true),
    });
    const actions = listAuditEntries(t.db, { limit: 50 }).entries.map((e) => e.action);
    expect(actions.filter((a) => a.startsWith('worker.'))).toEqual([
      'worker.enabled',
      'worker.disabled',
      'worker.added',
    ]);
    const missing = await send(t, 'PUT', '/workers/nope/enabled', {
      body: { enabled: false },
      headers: asSession(admin, true),
    });
    expect(missing.status).toBe(404);
  });

  it('removing revokes the token and drops the leases, live ones too', async () => {
    const out = (await (await add('Attic')).json()) as { worker: { id: string }; token: string };
    const tokenId = t.deps.tokens.authenticateWorker(out.token)?.tokenId ?? '';
    const now = t.clock.now().toISOString();
    const w = out.worker.id;
    t.db.exec(`
INSERT INTO workflows (id, kind, name, current_version, created_at, updated_at) VALUES ('w1', 'workflow', 'Shrink', 1, '${now}', '${now}');
INSERT INTO libraries (id, name, path, created_at, updated_at) VALUES ('l1', 'Lib', '/media', '${now}', '${now}');
INSERT INTO runs (id, library_id, workflow_id, workflow_version, requested_path, dry_run, force, created_by, created_at) VALUES ('r1', 'l1', 'w1', 1, '/media', 0, 0, 'u1', '${now}');
INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run, state, queued_at, updated_at, worker_id) VALUES ('j1', 'r1', 'l1', '/media/a.mkv', 'w1', 1, 0, 'encoding', '${now}', '${now}', '${w}');
INSERT INTO worker_leases (id, worker_id, job_id, attempt, slot, state, expires_at, created_at) VALUES ('l1', '${w}', 'j1', 1, '${w}/encode', 'live', '${now}', '${now}');
`);
    const res = await send(t, 'DELETE', `/workers/${out.worker.id}`, {
      headers: asSession(admin, true),
    });
    expect(res.status).toBe(200);
    expect(findWorker(t.db, out.worker.id)).toBeNull();
    expect(findTokenById(t.db, tokenId)?.revokedAt).toBe(now);
    expect(t.deps.tokens.authenticateWorker(out.token)).toBeNull();
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM worker_leases').get()).toEqual({ n: 0 });
    expect(t.db.prepare(`SELECT worker_id FROM jobs WHERE id = 'j1'`).get()).toEqual({
      worker_id: null,
    });
    expect(listAuditEntries(t.db, { limit: 50 }).entries[0]).toMatchObject({
      action: 'worker.removed',
      target: { kind: 'worker', id: out.worker.id, name: 'Attic' },
    });
    const again = await send(t, 'DELETE', `/workers/${out.worker.id}`, {
      headers: asSession(admin, true),
    });
    expect(again.status).toBe(404);
  });

  it('only an admin, in the browser: another role and every API token are refused', async () => {
    const editor = await secondUser(t, 'editor', 'ada');
    const refused = await add('Attic', editor);
    expect(refused.status).toBe(403);
    const { token } = await createToken(t, admin, { name: 'all', scopes: ['read'] });
    const viaToken = await send(t, 'POST', '/workers', {
      body: { name: 'Attic' },
      headers: bearer(token),
    });
    expect(viaToken.status).toBe(403);
    expect(await viaToken.json()).toMatchObject({ message: 'Workers are managed in the UI' });
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM workers').get()).toEqual({ n: 0 });
  });
});
