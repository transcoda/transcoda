import type { LibrarySavingsOutput, SavingsEstimate } from '@transcoda/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import {
  asSession,
  bearer,
  createToken,
  login,
  type Session,
  send,
} from '../../app/testing/http.ts';
import { insertLibrary, softDeleteLibrary } from '../../db/repos/libraries.ts';
import { insertRun } from '../../db/repos/runs.ts';
import { insertWorkflow, setActiveVersion } from '../../db/repos/workflows.ts';
import { addFile, addMeasured, encodeGraph, h264 } from '../../engine/savings/testing.ts';

const now = new Date('2026-10-26T00:04:00.000Z');

let t: TestApp;
let s: Session;

const get = async (path: string, headers = asSession(s, false)) => {
  const res = await send(t, 'GET', path, { headers });
  return {
    status: res.status,
    body: (await res.json()) as LibrarySavingsOutput & { code?: string },
  };
};
const post = async (path: string, body: unknown, headers = asSession(s, true)) => {
  const res = await send(t, 'POST', path, { body, headers });
  return { status: res.status, body: (await res.json()) as SavingsEstimate & { code?: string } };
};

beforeEach(async () => {
  t = createTestApp({
    start: now,
    capabilities: {
      available: true,
      path: '/usr/bin/ffmpeg',
      version: '7.1',
      encoders: ['libx265', 'aac'],
      hwaccels: [],
      filters: [],
    },
  });
  s = await login(t);
  for (const [id, name] of [
    ['w1', 'Shrink'],
    ['w2', 'Another'],
  ] as const) {
    insertWorkflow(t.db, { id, kind: 'workflow', name, graph: encodeGraph(), createdBy: 'u' }, now);
  }
  for (const [id, path] of [
    ['l1', '/media/tv'],
    ['l2', '/media/other'],
  ] as const) {
    insertLibrary(t.db, { id, name: id, path, recycleFolder: null, processHardlinked: false }, now);
  }
  // The file builders run their jobs as run r1 of workflow w1.
  insertRun(
    t.db,
    {
      id: 'r1',
      libraryId: 'l1',
      workflowId: 'w1',
      workflowVersion: 1,
      requestedPath: '/media/tv',
      dryRun: false,
      testEncode: false,
      force: false,
      createdBy: 'u',
    },
    now,
  );
  for (const r of [0.4, 0.45, 0.5, 0.55, 0.6]) {
    await addMeasured(t.db, encodeGraph(), h264(), 1000, r * 1000);
  }
  addFile(t.db, h264(), 10_000);
  addFile(t.db, null, 500);
});

describe('likely savings', () => {
  it('lists the workflows, the feeder first, and no estimate before one is made', async () => {
    setActiveVersion(t.db, 'w2', 1, 'u', now, 'l1');
    const { status, body } = await get('/libraries/l1/savings');
    expect(status).toBe(200);
    expect(body.estimate).toBeNull();
    expect(body.workflows).toEqual([
      { id: 'w2', name: 'Another', version: 1, feeds: true },
      { id: 'w1', name: 'Shrink', version: 1, feeds: false },
    ]);
  });

  it('estimates in the background: POST starts it, GET follows it to the result', async () => {
    const started = await post('/libraries/l1/savings', { workflowId: 'w1' });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      state: 'running',
      workflow: { id: 'w1', name: 'Shrink', version: 1 },
      result: null,
    });
    await expect
      .poll(async () => (await get('/libraries/l1/savings')).body.estimate?.state)
      .toBe('done');
    const { body } = await get('/libraries/l1/savings');
    expect(body.estimate?.result).toMatchObject({
      files: { files: 2, bytes: 10_500 },
      unread: { files: 1, bytes: 500 },
      estimated: { files: 1, bytes: 10_000 },
      saving: { low: 4500, middle: 5000, high: 5500 },
    });
    // Another library has none.
    expect((await get('/libraries/l2/savings')).body.estimate).toBeNull();
  });

  it('cancels a running estimate', async () => {
    // Enough files that it is still walking when the cancel comes.
    for (let i = 0; i < 2000; i++) addFile(t.db, h264(), 1000);
    await post('/libraries/l1/savings', { workflowId: 'w1' });
    const res = await send(t, 'POST', '/libraries/l1/savings/cancel', {
      body: {},
      headers: asSession(s, true),
    });
    expect(res.status).toBe(200);
    expect((await get('/libraries/l1/savings')).body.estimate?.state).toBe('canceled');
  });

  it('NOT_FOUND for an unknown workflow or library, or a deleted library', async () => {
    expect((await post('/libraries/l1/savings', { workflowId: 'nope' })).status).toBe(404);
    expect((await post('/libraries/nope/savings', { workflowId: 'w1' })).status).toBe(404);
    expect((await get('/libraries/nope/savings')).status).toBe(404);
    softDeleteLibrary(t.db, 'l2', now);
    expect((await get('/libraries/l2/savings')).status).toBe(404);
  });

  it('reads with `read`; starting and canceling need `jobs:manage`', async () => {
    const read = await createToken(t, s, { name: 'ro', scopes: ['read'] });
    expect((await get('/libraries/l1/savings', bearer(read.token))).status).toBe(200);
    expect(
      (await post('/libraries/l1/savings', { workflowId: 'w1' }, bearer(read.token))).status,
    ).toBe(403);
    const manage = await createToken(t, s, { name: 'm', scopes: ['jobs:manage'] });
    expect(
      (await post('/libraries/l1/savings', { workflowId: 'w1' }, bearer(manage.token))).status,
    ).toBe(200);
  });
});
