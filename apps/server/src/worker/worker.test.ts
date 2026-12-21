// An in-process worker against a served test app (docs/workers.md): the whole lease, and every
// way it ends early, with the worker's scratch removed and the library untouched.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSpawner } from '../engine/encode/process.ts';
import { LEASE_TTL_MS } from '../engine/remote/protocol.ts';
import {
  type RemoteSetup,
  remoteSetup,
  SERVER_VERSION,
  SOURCE,
  TEST_CAPS,
  until,
} from '../engine/remote/testing.ts';
import { createLogger } from '../platform/logger.ts';
import { checkWorkerHealth } from './health.ts';
import { runWorker } from './worker.ts';

vi.setConfig({ testTimeout: 30_000 });

let s: RemoteSetup;
let spawner: FakeSpawner;
let stop: AbortController;
let running: Promise<void>;
let skew: number;

beforeEach(async () => {
  s = await remoteSetup();
  spawner = new FakeSpawner();
  stop = new AbortController();
  skew = 0;
});
afterEach(async () => {
  stop.abort();
  await running;
  await s.close();
});

function start(): void {
  running = runWorker({
    config: {
      transcodeDir: s.scratch,
      ffmpegPath: 'ffmpeg',
      worker: { serverUrl: s.url, plainHttp: false, token: s.token, name: 'attic', maxSlots: 1 },
    },
    log: createLogger('test'),
    version: SERVER_VERSION,
    probe: async () => TEST_CAPS,
    signal: stop.signal,
    spawner,
    heartbeatMs: 20,
    retryMs: 20,
    now: () => Date.now() + skew,
  });
}

const leaseDirs = async () => (await readdir(s.scratch)).filter((n) => n.startsWith('lease-'));

/** A job for the worker, the engine started, and the worker's ffmpeg running. */
async function encoding(): Promise<string> {
  const id = await s.queued();
  start();
  await until('ffmpeg on the worker', () => spawner.calls.length === 1);
  return id;
}

describe('a remote worker', () => {
  it('downloads, encodes in its scratch, uploads; the server replaces the file; scratch is removed', async () => {
    await mkdir(join(s.scratch, 'lease-left-over'));
    const id = await encoding();
    const call = spawner.calls[0];
    if (!call) throw new Error('no spawn');
    const dir = (await leaseDirs())[0] as string;
    expect(dir).toMatch(/^lease-[0-9a-f-]{36}$/);
    // The server's argv with the scratch files and file-only input protocols.
    const input = call.args[call.args.indexOf('-i') + 1] as string;
    expect(input).toBe(join(s.scratch, dir, 'in-0.mkv'));
    expect(call.args[call.args.indexOf('-i') - 2]).toBe('-protocol_whitelist');
    expect(call.args.at(-1)).toBe(join(s.scratch, dir, 'out.mkv'));
    expect(call.args.join(' ')).not.toContain(s.root);
    expect(s.local.calls).toHaveLength(1); // only the job keeping the local slot busy

    spawner.emitStderr('Stream mapping: worker');
    spawner.emitProgress({ outTimeSeconds: 30, speed: 1, fps: 25, sizeBytes: 300 });
    await until('progress', () => s.job(id).progress !== null);
    const out = Buffer.alloc(600, 1);
    await writeFile(call.args.at(-1) as string, out);
    spawner.exit(0);
    await until('done', () => s.job(id).state === 'done');
    expect((await s.library())['a.mkv']).toEqual(out);
    expect(await s.t.deps.engine.jobLog(id)).toContain('Stream mapping: worker');
    await until('scratch removed', async () => (await leaseDirs()).length === 0);
    expect(checkWorkerHealth(s.scratch)).toBe(0);
  });

  it('pause and resume stop and continue its ffmpeg; cancel kills it and removes the scratch', async () => {
    const id = await encoding();
    expect(s.t.deps.engine.scheduler.pauseJob(id)).toBe('ok');
    await until('SIGSTOP', () => spawner.signals.includes('SIGSTOP'));
    expect(s.t.deps.engine.scheduler.resumeJob(id)).toBe('ok');
    await until('SIGCONT', () => spawner.signals.includes('SIGCONT'));
    s.t.deps.engine.scheduler.cancelJob(id);
    await until('SIGKILL', () => spawner.signals.includes('SIGKILL'));
    await until('scratch removed', async () => (await leaseDirs()).length === 0);
    await until('cancelled', () => s.job(id).state === 'cancelled');
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('a server restart under it: the heartbeat hears 410, ffmpeg is killed and the scratch removed', async () => {
    await encoding();
    await s.restart();
    await until('SIGKILL', () => spawner.signals.includes('SIGKILL'));
    await until('scratch removed', async () => (await leaseDirs()).length === 0);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });

  it('with no heartbeat through for a lease lifetime it kills ffmpeg and removes the scratch', async () => {
    const id = await encoding();
    // The server is down, and the worker's clock moves on.
    await s.offline();
    expect(spawner.signals).toEqual([]);
    skew = LEASE_TTL_MS + 1;
    await until('SIGKILL', () => spawner.signals.includes('SIGKILL'));
    await until('scratch removed', async () => (await leaseDirs()).length === 0);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
    expect(s.job(id).state).not.toBe('done');
  });

  it('stopping the worker kills its ffmpeg and removes the scratch', async () => {
    await encoding();
    stop.abort();
    await running;
    expect(spawner.signals).toContain('SIGKILL');
    expect(await leaseDirs()).toEqual([]);
    expect((await s.library())['a.mkv']).toEqual(SOURCE);
  });
});
