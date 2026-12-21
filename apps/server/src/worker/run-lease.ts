// One lease on a worker (docs/workers.md, "A lease"): download the inputs into the lease's own
// scratch folder and check them against the server's sha-256, run ffmpeg there, send its progress
// and stderr lines with each heartbeat, then upload the output. The server's "cancel", a 410, or
// no successful heartbeat for a lease's lifetime kills ffmpeg; the folder is removed at every end.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProcessSpawner, RunnerProcess } from '../engine/encode/process.ts';
import { ArgvRefused, workerArgv } from '../engine/remote/argv.ts';
import {
  type EncodeEvent,
  type HeartbeatBody,
  LEASE_TTL_MS,
  type Lease,
  MAX_EVENTS,
  MAX_LINE,
} from '../engine/remote/protocol.ts';
import type { Logger } from '../platform/logger.ts';
import { CallFailed, LeaseGone, type WorkerClient } from './client.ts';

export interface LeaseContext {
  client: WorkerClient;
  /** TRANSCODA_TRANSCODE_DIR: each lease gets `lease-<id>` in it. */
  scratch: string;
  ffmpegPath: string;
  spawner: ProcessSpawner;
  log: Logger;
  heartbeatMs: number;
  now: () => number;
  /** Aborted when the worker stops: every lease kills its ffmpeg and cleans up. */
  stopping: AbortSignal;
}

/** Tries of a download or an upload before the worker gives the lease up. */
const TRIES = 3;
/** Events kept while the server cannot be reached; the oldest go first. */
const MAX_QUEUED = 20 * MAX_EVENTS;

export const leaseDir = (scratch: string, leaseId: string) => join(scratch, `lease-${leaseId}`);

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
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

export async function runLease(ctx: LeaseContext, lease: Lease): Promise<void> {
  const { client, log } = ctx;
  const id = lease.leaseId;
  const dir = leaseDir(ctx.scratch, id);
  const abort = new AbortController();
  let phase: HeartbeatBody['phase'] = 'download';
  let paused = false;
  let proc: RunnerProcess | null = null;
  let events: EncodeEvent[] = [];
  let exit: HeartbeatBody['exit'];
  let exitSent = false;
  let failed: string | undefined;
  let outputBytes: number | null = null;
  let serverSha: (string | null)[] = [];
  let lastOk = ctx.now();

  const stop = (why: string) => {
    if (abort.signal.aborted) return;
    log.warn({ msg: 'lease stopped', lease: id, why });
    abort.abort();
    proc?.kill();
  };
  const onStopping = () => stop('the worker is stopping');
  ctx.stopping.addEventListener('abort', onStopping);

  const push = (e: EncodeEvent) => {
    events.push(e);
    if (events.length > MAX_QUEUED) events.splice(0, events.length - MAX_QUEUED);
  };

  // One heartbeat at a time, in order; each takes up to MAX_EVENTS events, the exit with the last.
  const send = async (): Promise<void> => {
    if (abort.signal.aborted) return;
    const batch = events.slice(0, MAX_EVENTS);
    const rest = events.slice(batch.length);
    const withExit = exit !== undefined && rest.length === 0;
    const body: HeartbeatBody = {
      phase,
      paused,
      events: batch,
      outputBytes,
      ...(withExit ? { exit } : {}),
      ...(failed !== undefined ? { failed } : {}),
    };
    events = rest;
    try {
      const reply = await client.heartbeat(id, body);
      lastOk = ctx.now();
      if (withExit) exitSent = true;
      serverSha = [];
      for (const i of reply.inputs) serverSha[i.index] = i.sha256;
      if (reply.command === 'cancel') stop('the server cancelled it');
      else if (reply.command === 'pause' && proc && !paused) {
        proc.pause();
        paused = true;
      } else if (reply.command === 'resume' && proc && paused) {
        proc.resume();
        paused = false;
      }
    } catch (err) {
      if (err instanceof LeaseGone) return stop('the lease is no longer live');
      events = [...batch, ...events];
      if (ctx.now() - lastOk > LEASE_TTL_MS) stop('no heartbeat got through for a lease lifetime');
    }
  };
  let chain = Promise.resolve();
  const beat = () => {
    chain = chain.then(send);
    return chain;
  };
  /** Sends until every queued event (and the exit, when set) got through, or the lease ends. */
  const flush = async () => {
    while (!abort.signal.aborted && (events.length > 0 || (exit !== undefined && !exitSent))) {
      const before = lastOk;
      await beat();
      if (lastOk === before) await wait(ctx.heartbeatMs, abort.signal);
    }
  };
  const giveUp = async (why: string) => {
    failed = why.slice(0, 500);
    log.warn({ msg: 'lease given up', lease: id, why: failed });
    await beat();
  };

  const timer = setInterval(() => void beat(), ctx.heartbeatMs);
  timer.unref?.();
  try {
    await mkdir(dir, { mode: 0o700 });
    // Inputs, each checked against the server's sha-256 of the same send; one more try each.
    const inputs: string[] = [];
    for (const input of lease.inputs) {
      const dest = join(dir, `in-${input.index}${input.ext ? `.${input.ext}` : ''}`);
      let ok = false;
      for (let t = 0; t < TRIES && !ok && !abort.signal.aborted; t++) {
        try {
          const got = await client.download(id, input.index, dest, abort.signal);
          await beat();
          ok = got.size === input.size && serverSha[input.index] === got.sha256;
          if (!ok) log.warn({ msg: 'input did not match, downloading again', lease: id });
        } catch (err) {
          if (err instanceof LeaseGone) stop('the lease is no longer live');
          else if (!abort.signal.aborted) await wait(ctx.heartbeatMs, abort.signal);
        }
      }
      if (abort.signal.aborted) return;
      if (!ok) return await giveUp(`input ${input.index} could not be downloaded intact`);
      inputs[input.index] = dest;
    }
    const output = join(dir, `out${lease.outputExt ? `.${lease.outputExt}` : ''}`);
    let args: string[];
    try {
      args = workerArgv(lease.args, inputs, output);
    } catch (err) {
      if (err instanceof ArgvRefused) return await giveUp(`argv refused: ${err.message}`);
      throw err;
    }
    phase = 'encode';
    proc = ctx.spawner.spawn(ctx.ffmpegPath, args, {
      logPath: join(dir, 'ffmpeg.log'),
      log,
      onProgress: (s) => {
        outputBytes = s.sizeBytes;
        push({ progress: s });
      },
      onStderrLine: (line) => push({ line: line.slice(0, MAX_LINE) }),
    });
    let result: Awaited<RunnerProcess['done']>;
    try {
      result = await proc.done;
    } catch (err) {
      return await giveUp(`ffmpeg could not start: ${err instanceof Error ? err.message : err}`);
    }
    if (abort.signal.aborted) return;
    exit = { code: result.code, signal: result.signal };
    await flush();
    if (abort.signal.aborted || result.code !== 0) return;
    phase = 'upload';
    const size = (await stat(output)).size;
    const sha = await sha256Of(output);
    for (let t = 0; t < TRIES && !abort.signal.aborted; t++) {
      try {
        const status = await client.upload(id, output, size, sha);
        // 409: the server already holds it (an answer lost on the way back).
        if (status === 200 || status === 409) return;
        if (status === 413 || status === 507) return await giveUp(`upload refused (${status})`);
      } catch (err) {
        if (err instanceof LeaseGone) return stop('the lease is no longer live');
        if (!(err instanceof CallFailed)) throw err;
      }
      await wait(ctx.heartbeatMs, abort.signal);
    }
    if (!abort.signal.aborted) await giveUp('the output could not be uploaded');
  } finally {
    clearInterval(timer);
    ctx.stopping.removeEventListener('abort', onStopping);
    abort.abort();
    proc?.kill();
    await chain;
    await rm(dir, { recursive: true, force: true });
  }
}
