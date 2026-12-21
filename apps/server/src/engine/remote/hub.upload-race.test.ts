// The hub's upload when the lease is lost after the live check but before the rename finished
// (hub.ts, `upload`): the worker hears 410, and the lease stays lost. receiveFile is wrapped so
// the lease can end at exactly that point.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findLease } from '../../db/repos/worker-leases.ts';
import { findWorker, type WorkerRow } from '../../db/repos/workers.ts';
import { LEASE_TTL_MS, type Lease } from './protocol.ts';
import {
  type RemoteSetup,
  remoteSetup,
  SERVER_VERSION,
  SOURCE,
  TEST_CAPS,
  until,
} from './testing.ts';

const hook = vi.hoisted(() => ({ afterReceive: null as (() => void) | null }));
vi.mock('./upload.ts', async (real) => {
  const mod = await real<typeof import('./upload.ts')>();
  return {
    ...mod,
    receiveFile: async (...args: Parameters<typeof mod.receiveFile>) => {
      const got = await mod.receiveFile(...args);
      hook.afterReceive?.();
      return got;
    },
  };
});

vi.setConfig({ testTimeout: 30_000 });

let s: RemoteSetup;
beforeEach(async () => {
  s = await remoteSetup();
});
afterEach(async () => {
  hook.afterReceive = null;
  await s.close();
});

describe('an upload whose lease is lost during the rename', () => {
  it('is not accepted: 410, the lease stays lost, and the library is untouched', async () => {
    const { workers } = s.t.deps;
    workers.hello(findWorker(s.t.db, s.workerId) as WorkerRow, {
      appVersion: SERVER_VERSION,
      ffmpegVersion: '9.0.2',
      capabilities: TEST_CAPS,
      encodeSlots: 1,
      name: null,
    });
    const w = findWorker(s.t.db, s.workerId) as WorkerRow;
    const id = await s.queued();
    await until('offered', () => workers.liveLeases().length === 1);
    const lease = (await workers.poll(w, 1, AbortSignal.timeout(1000))) as Lease;
    expect(lease.jobId).toBe(id);
    workers.heartbeat(w, lease.leaseId, {
      phase: 'encode',
      paused: false,
      events: [],
      outputBytes: null,
      exit: { code: 0, signal: null },
    });
    const out = Buffer.alloc(600, 5);
    hook.afterReceive = () => {
      s.t.clock.advance(LEASE_TTL_MS + 1);
      workers.sweep();
    };
    const sent = await workers.upload(w, lease.leaseId, {
      length: out.length,
      sha256: createHash('sha256').update(out).digest('hex'),
      body: new Blob([out]).stream(),
    });
    expect(sent.status).toBe(410);
    expect(findLease(s.t.db, lease.leaseId)?.state).toBe('lost');
    expect(s.job(id).state).not.toBe('done');
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });
});
