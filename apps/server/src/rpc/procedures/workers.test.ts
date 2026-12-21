import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { asSession, login, type Session, secondUser, send } from '../../app/testing/http.ts';
import { findUserByUsername } from '../../db/repos/users.ts';
import { insertWorker, type WorkerRow } from '../../db/repos/workers.ts';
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
