// The hub through its routes, driven by hand as a worker would (docs/workers.md): every way a
// lease ends, and the library untouched on each failure path.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findLease } from '../../db/repos/worker-leases.ts';
import { findWorker, type WorkerRow } from '../../db/repos/workers.ts';
import { LEASE_TTL_MS, type Lease, SHA256_HEADER } from './protocol.ts';
import { WORKER_ONLINE_MS } from './slots.ts';
import {
  type RemoteSetup,
  remoteSetup,
  SERVER_VERSION,
  SOURCE,
  TEST_CAPS,
  until,
} from './testing.ts';

vi.setConfig({ testTimeout: 30_000 });

let s: RemoteSetup;
beforeEach(async () => {
  s = await remoteSetup();
});
afterEach(async () => {
  await s.close();
});

/** A call as the worker makes it; once more when a kept-alive socket died under a restart. */
async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const go = () =>
    fetch(`${s.url}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${s.token}`, ...(init.headers as Record<string, string>) },
    });
  try {
    return await go();
  } catch {
    return go();
  }
}
const post = (path: string, body: unknown) =>
  call(path, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

async function hello(version = SERVER_VERSION) {
  const res = await post('/api/workers/hello', {
    appVersion: version,
    ffmpegVersion: '9.0.2',
    capabilities: TEST_CAPS,
    encodeSlots: 1,
    name: null,
  });
  return (await res.json()) as { accepted: boolean; reason: string | null };
}

/** Hello, a queued job waiting while this server's slot is busy, and the worker's lease for it. */
async function leased(): Promise<{ id: string; lease: Lease }> {
  expect((await hello()).accepted).toBe(true);
  const id = await s.queued();
  let lease: Lease | null = null;
  await until('a lease', async () => {
    const res = await post('/api/workers/lease', { freeSlots: 1 });
    lease = ((await res.json()) as { lease: Lease | null }).lease;
    return lease !== null;
  });
  return { id, lease: lease as unknown as Lease };
}

const beat = (lease: Lease, body: Record<string, unknown> = {}) =>
  post(`/api/workers/leases/${lease.leaseId}/heartbeat`, {
    phase: 'encode',
    paused: false,
    events: [],
    outputBytes: null,
    ...body,
  });

/** PUT the output; `send` bytes of `bytes`, then the socket ends (a cut connection when short). */
function put(lease: Lease, bytes: Buffer, send = bytes.length): Promise<number> {
  const url = new URL(`${s.url}/api/workers/leases/${lease.leaseId}/output`);
  return new Promise((resolve) => {
    const req = request(
      url,
      {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${s.token}`,
          'content-length': String(bytes.length),
          [SHA256_HEADER]: createHash('sha256').update(bytes).digest('hex'),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', () => resolve(0));
    if (send < bytes.length) {
      req.write(bytes.subarray(0, send), () => setTimeout(() => req.destroy(), 50));
    } else req.end(bytes);
  });
}

const leaseState = (id: string) => findLease(s.t.db, id)?.state;

/** The worker's next lease, after `last`. */
async function nextLease(last: Lease): Promise<Lease> {
  let lease: Lease | null = null;
  await until('the next lease', async () => {
    const res = await post('/api/workers/lease', { freeSlots: 1 });
    lease = ((await res.json()) as { lease: Lease | null }).lease;
    return lease !== null && lease.leaseId !== last.leaseId;
  });
  return lease as unknown as Lease;
}

describe('the worker hub', () => {
  it('serves the inputs with their sha-256, takes the lines and the output, and the job finishes', async () => {
    const { id, lease } = await leased();
    expect(lease.args.at(-1)).toBe('{output}');
    expect(lease.inputs).toEqual([{ index: 0, size: SOURCE.length, ext: 'mkv' }]);
    expect(s.local.calls).toHaveLength(1); // only the job keeping the local slot busy

    const input = await call(`/api/workers/leases/${lease.leaseId}/inputs/0`);
    expect(Buffer.from(await input.arrayBuffer())).toEqual(SOURCE);
    const sha = createHash('sha256').update(SOURCE).digest('hex');
    const reply = await (
      await beat(lease, {
        events: [
          { line: 'Stream mapping: ok' },
          { progress: { outTimeSeconds: 30, speed: 2, fps: 50, sizeBytes: 300 } },
          { line: 'bad\u0007bell' },
        ],
      })
    ).json();
    expect(reply).toMatchObject({ command: 'continue', inputs: [{ index: 0, sha256: sha }] });
    expect(s.job(id).progress).toMatchObject({ percent: 50 });
    // Not before ffmpeg reported a clean exit.
    const out = Buffer.alloc(600, 1);
    expect(await put(lease, out)).toBe(409);
    await beat(lease, { exit: { code: 0, signal: null } });
    expect(await put(lease, out)).toBe(200);
    await until('done', () => s.job(id).state === 'done');
    expect(leaseState(lease.leaseId)).toBe('uploaded');
    expect(s.workerOf(id)).toBe(s.workerId);
    expect((await s.library())['a.mkv']).toEqual(out);
    // Accepted once: a repeat is refused, and a heartbeat hears the lease is over.
    expect(await put(lease, out)).toBe(409);
    expect((await beat(lease)).status).toBe(410);
    const log = (await s.t.deps.engine.jobLog(id)) ?? '';
    expect(log).toContain('Stream mapping: ok\nbad bell\n');
  });

  it('loses a lease whose heartbeats stop: the job is queued again with its attempt, and the library is untouched', async () => {
    const { id, lease } = await leased();
    await beat(lease);
    s.t.clock.advance(LEASE_TTL_MS + 1);
    s.t.deps.workers.sweep();
    expect(leaseState(lease.leaseId)).toBe('lost');
    // Not the file's fault: back to the queue, the attempt and failed GPUs as they were, and the
    // worker takes it again (this server's slot is still busy).
    const next = await nextLease(lease);
    expect(next.jobId).toBe(id);
    expect(s.job(id)).toMatchObject({ attempt: 1, failedGpus: [] });
    expect(s.local.calls).toHaveLength(1);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
    // A late heartbeat or upload of the lost lease hears 410: stop and clean up.
    expect((await beat(lease)).status).toBe(410);
    expect(await put(lease, Buffer.alloc(10))).toBe(410);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('a job whose worker is lost three times fails with encode, and the library is untouched', async () => {
    const { id, lease } = await leased();
    let current = lease;
    for (let n = 1; n <= 3; n++) {
      s.t.clock.advance(LEASE_TTL_MS + 1);
      s.t.deps.workers.sweep();
      expect(leaseState(current.leaseId)).toBe('lost');
      if (n < 3) current = await nextLease(current);
    }
    await until('failed', () => s.job(id).state === 'failed');
    expect(s.job(id)).toMatchObject({
      attempt: 1,
      failureCode: 'encode',
      reason:
        'the remote worker was lost 3 times (last: the worker stopped answering); not tried again',
    });
    expect(s.workerOf(id)).toBeNull();
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('a worker that gives up loses its lease the same way', async () => {
    const { id, lease } = await leased();
    await beat(lease, { failed: 'the input did not match twice' });
    expect(leaseState(lease.leaseId)).toBe('lost');
    const next = await nextLease(lease);
    expect(next.jobId).toBe(id);
    expect(s.job(id)).toMatchObject({
      attempt: 1,
      reason: 'the worker gave up: the input did not match twice; trying again',
    });
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('an upload cut halfway leaves no file, the lease live, and a second send is taken', async () => {
    const { id, lease } = await leased();
    await beat(lease, { exit: { code: 0, signal: null } });
    const out = Buffer.alloc(4 * 1024 * 1024, 3);
    await put(lease, out, 1024 * 1024);
    const dir = join(s.transcodeDir, id);
    await until('the part file is gone', async () =>
      (await readdir(dir)).every((f) => !f.endsWith('.part')),
    );
    expect(leaseState(lease.leaseId)).toBe('live');
    expect(s.job(id).state).not.toBe('done');
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
    // A wrong sha-256 is refused too, and leaves nothing.
    const bad = await call(`/api/workers/leases/${lease.leaseId}/output`, {
      method: 'PUT',
      body: out,
      headers: { [SHA256_HEADER]: '0'.repeat(64) },
    });
    expect(bad.status).toBe(400);
    expect(await put(lease, out)).toBe(200);
    await until('done', () => s.job(id).state === 'done');
    expect((await s.library())['a.mkv']).toEqual(out);
  });

  it("an upload that outlives its lease leaves the next attempt's output alone", async () => {
    const { id, lease } = await leased();
    await beat(lease, { exit: { code: 0, signal: null } });
    const out = Buffer.alloc(1024 * 1024, 4);
    const url = new URL(`${s.url}/api/workers/leases/${lease.leaseId}/output`);
    let req: ReturnType<typeof request> | undefined;
    const status = new Promise<number>((resolve) => {
      req = request(
        url,
        {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${s.token}`,
            'content-length': String(out.length),
            [SHA256_HEADER]: createHash('sha256').update(out).digest('hex'),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', () => resolve(0));
    });
    const dir = join(s.transcodeDir, id);
    await new Promise<void>((r) => req?.write(out.subarray(0, 1024), () => r()));
    await until('receiving', async () => (await readdir(dir)).some((f) => f.endsWith('.part')));
    // The lease is lost mid-upload; the job goes back to the worker as a new lease.
    s.t.clock.advance(LEASE_TTL_MS + 1);
    s.t.deps.workers.sweep();
    await nextLease(lease);
    const output = join(dir, 'out.mkv');
    await writeFile(output, 'the next attempt');
    req?.end(out.subarray(1024));
    expect(await status).toBe(410);
    expect(await readFile(output, 'utf8')).toBe('the next attempt');
    expect((await readdir(dir)).filter((f) => f.endsWith('.part'))).toEqual([]);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('refuses an upload larger than twice the inputs (100 MB floor) before reading it', async () => {
    const { lease } = await leased();
    await beat(lease, { exit: { code: 0, signal: null } });
    const status = await new Promise<number>((resolve) => {
      const req = request(
        new URL(`${s.url}/api/workers/leases/${lease.leaseId}/output`),
        {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${s.token}`,
            'content-length': String(100_000_001),
            [SHA256_HEADER]: 'a'.repeat(64),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
          req.destroy();
        },
      );
      req.on('error', () => {});
      req.write(Buffer.alloc(10));
    });
    expect(status).toBe(413);
    expect(leaseState(lease.leaseId)).toBe('live');
  });

  it('a failed ffmpeg on the worker fails the attempt with its lines, and nothing is written', async () => {
    const { id, lease } = await leased();
    await beat(lease, {
      events: [{ line: 'Error while opening encoder' }],
      exit: { code: 1, signal: null },
    });
    expect(leaseState(lease.leaseId)).toBe('released');
    // Retried once, as any failed encode: the worker takes the second attempt too.
    const next = await nextLease(lease);
    expect(next.attempt).toBe(2);
    expect(s.job(id)).toMatchObject({
      attempt: 2,
      reason: 'ffmpeg exited 1: Error while opening encoder',
    });
    expect((await beat(lease)).status).toBe(410);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('a restart loses the live lease: the worker hears 410, and the library is untouched', async () => {
    const { lease } = await leased();
    await beat(lease);
    await s.restart();
    expect(leaseState(lease.leaseId)).toBe('lost');
    expect((await beat(lease)).status).toBe(410);
    expect(await put(lease, Buffer.alloc(10))).toBe(410);
    expect((await call(`/api/workers/leases/${lease.leaseId}/inputs/0`)).status).toBe(410);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('cancel and pause reach the worker as commands; a cancelled lease says cancel, then nothing is taken', async () => {
    const { id, lease } = await leased();
    expect(s.t.deps.engine.scheduler.pauseJob(id)).toBe('ok');
    expect(await (await beat(lease)).json()).toMatchObject({ command: 'pause' });
    expect(await (await beat(lease, { paused: true })).json()).toMatchObject({
      command: 'continue',
    });
    expect(s.t.deps.engine.scheduler.resumeJob(id)).toBe('ok');
    expect(await (await beat(lease, { paused: true })).json()).toMatchObject({ command: 'resume' });
    s.t.deps.engine.scheduler.cancelJob(id);
    await until('cancelled', () => s.job(id).state === 'cancelled');
    expect(leaseState(lease.leaseId)).toBe('cancelled');
    expect(await (await beat(lease)).json()).toMatchObject({ command: 'cancel' });
    expect(await put(lease, Buffer.alloc(10))).toBe(410);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('a waiting job goes to no worker that is on another version, disabled or offline; an online one takes it', async () => {
    const at = (ms: number) => new Date(s.t.clock.now().getTime() - ms).toISOString();
    const set = (sql: string, ...args: unknown[]) =>
      s.t.db.prepare(`UPDATE workers SET ${sql}`).run(...args);
    set(
      'app_version = ?, capabilities = ?, encode_slots = 1, last_seen_at = ?',
      '0.0.1',
      JSON.stringify(TEST_CAPS),
      at(0),
    );
    const id = await s.queued();
    await until('ready for a slot', () => s.job(id).lane === 'encode');
    const nothing = async () => {
      s.t.deps.engine.scheduler.tick();
      await new Promise((r) => setTimeout(r, 50));
      expect(s.t.deps.workers.liveLeases()).toEqual([]);
      expect(s.job(id).state).not.toBe('encoding');
      expect(s.t.deps.engine.scheduler.status().encodeSlots).toHaveLength(1);
    };
    await nothing(); // needs update
    set('app_version = ?, enabled = 0', SERVER_VERSION);
    await nothing(); // disabled
    set('enabled = 1, last_seen_at = ?', at(WORKER_ONLINE_MS + 1));
    await nothing(); // offline
    expect(s.local.calls).toHaveLength(1);
    // Its hello brings it online: its slot is listed and the job goes to it.
    expect((await hello()).accepted).toBe(true);
    expect(s.t.deps.engine.scheduler.status().encodeSlots.map((x) => x.label)).toEqual([
      'Encode',
      'Attic',
    ]);
    const lease = await nextLease({ leaseId: '' } as Lease);
    expect(lease.jobId).toBe(id);
    await until('encoding on the worker', () => s.job(id).encodedOn === 'Attic');
    expect(s.workerOf(id)).toBe(s.workerId);
    expect(s.local.calls).toHaveLength(1);
  });

  it('a worker disabled since its request came in is handed no lease', async () => {
    expect((await hello()).accepted).toBe(true);
    const enabled = findWorker(s.t.db, s.workerId) as WorkerRow;
    const id = await s.queued();
    await until('offered', () => s.t.deps.workers.liveLeases().length === 1);
    s.t.db.prepare('UPDATE workers SET enabled = 0').run();
    const signal = AbortSignal.timeout(100);
    expect(await s.t.deps.workers.poll(enabled, 1, signal)).toBeNull();
    expect(s.job(id).state).not.toBe('done');
  });

  it('a worker on another version, or disabled, gets no lease; a lease is only for its own worker', async () => {
    expect(await hello('0.0.1')).toMatchObject({ accepted: false });
    expect((await post('/api/workers/lease', { freeSlots: 1 })).status).toBe(409);
    s.t.db.prepare('UPDATE workers SET enabled = 0').run();
    expect(await hello()).toMatchObject({ accepted: false, reason: 'it is disabled in Settings' });
    const res = await post('/api/workers/lease', { freeSlots: 1 });
    expect(await res.json()).toEqual({ lease: null });
    // Unknown leases and bad bodies.
    expect((await beat({ leaseId: 'nope' } as Lease)).status).toBe(410);
    expect((await post('/api/workers/hello', { appVersion: 1 })).status).toBe(400);
    expect((await call('/api/workers/leases/x/inputs/01')).status).toBe(404);
  });
});
