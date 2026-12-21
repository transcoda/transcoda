// A remote worker (TRANSCODA_MODE=worker; docs/workers.md): no database, no web UI, no listening
// port and no plugins. It says hello to its server, asks for leases while it has a free slot, and
// runs each in its own scratch folder. Its imports stay out of db/, http/, plugins/ and the rest
// of the server (worker.imports.test.ts).
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Capabilities } from '@transcoda/contract';
import { nodeSpawner, type ProcessSpawner } from '../engine/encode/process.ts';
import { HEARTBEAT_MS } from '../engine/remote/protocol.ts';
import type { Config } from '../platform/config.ts';
import type { Logger } from '../platform/logger.ts';
import type { WorkerConfig } from '../platform/worker-config.ts';
import { CallFailed, WorkerClient } from './client.ts';
import { recordHealthy } from './health.ts';
import { runLease } from './run-lease.ts';

export interface WorkerDeps {
  config: Pick<Config, 'transcodeDir' | 'ffmpegPath'> & { worker: WorkerConfig };
  log: Logger;
  version: string;
  /** What this machine's ffmpeg can do, as the server probes its own. */
  probe: () => Promise<Capabilities>;
  /** Aborted to stop: running leases kill their ffmpeg and clean up. */
  signal: AbortSignal;
  spawner?: ProcessSpawner;
  heartbeatMs?: number;
  /** Wait after a refused hello or a failed call (default 30 s). */
  retryMs?: number;
  /** The clock a lease's lifetime is measured by (tests; default Date.now). */
  now?: () => number;
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });

/** Removes the lease folders a previous run left (a crash, a kill). */
async function wipeLeftovers(scratch: string): Promise<void> {
  for (const name of await readdir(scratch)) {
    if (name.startsWith('lease-')) await rm(join(scratch, name), { recursive: true, force: true });
  }
}

export async function runWorker(deps: WorkerDeps): Promise<void> {
  const { config, log, signal } = deps;
  const wc = config.worker;
  const scratch = config.transcodeDir;
  const retryMs = deps.retryMs ?? 30_000;
  await mkdir(scratch, { recursive: true });
  await wipeLeftovers(scratch);
  if (wc.plainHttp) {
    log.warn({
      msg: 'TRANSCODA_SERVER_URL is plain http: the token and the media cross the network unencrypted',
    });
  }
  const caps = await deps.probe();
  const slots = wc.maxSlots ?? 1;
  const client = new WorkerClient(wc.serverUrl, wc.token, () => recordHealthy(scratch, new Date()));
  const running = new Set<Promise<void>>();
  const ctx = {
    client,
    scratch,
    ffmpegPath: config.ffmpegPath,
    spawner: deps.spawner ?? nodeSpawner,
    log,
    heartbeatMs: deps.heartbeatMs ?? HEARTBEAT_MS,
    now: deps.now ?? (() => Date.now()),
    stopping: signal,
  };
  log.info({ msg: 'worker started', server: wc.serverUrl, slots });

  while (!signal.aborted) {
    try {
      const hello = await client.hello({
        appVersion: deps.version,
        ffmpegVersion: caps.available ? caps.version : null,
        capabilities: caps,
        encodeSlots: slots,
        name: wc.name,
      });
      if (!hello.accepted) {
        log.warn({ msg: 'the server gives this worker no jobs', reason: hello.reason });
        await wait(retryMs, signal);
        continue;
      }
    } catch (err) {
      log.warn({ msg: 'hello failed', error: err instanceof Error ? err.message : String(err) });
      await wait(retryMs, signal);
      continue;
    }
    // Leases until a call fails; a 409 means the server wants a new hello (it was updated).
    while (!signal.aborted) {
      if (running.size >= slots) {
        await Promise.race([...running, wait(retryMs, signal)]);
        continue;
      }
      let lease: Awaited<ReturnType<WorkerClient['lease']>>;
      try {
        lease = await client.lease(slots - running.size, signal);
      } catch (err) {
        if (signal.aborted) break;
        if (!(err instanceof CallFailed && err.status === 409)) {
          log.warn({ msg: 'lease request failed', error: (err as Error).message });
          await wait(retryMs, signal);
        }
        break;
      }
      if (!lease) continue;
      log.info({ msg: 'lease taken', lease: lease.leaseId, job: lease.jobId });
      const run: Promise<void> = runLease(ctx, lease)
        .catch((err: unknown) => {
          log.error({ msg: 'lease failed', lease: lease.leaseId, error: String(err) });
        })
        .finally(() => running.delete(run));
      running.add(run);
    }
  }
  await Promise.allSettled([...running]);
  log.info({ msg: 'worker stopped' });
}
