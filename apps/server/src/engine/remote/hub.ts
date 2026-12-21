// The server's side of remote workers (docs/workers.md): hands a job's encode to a worker as a
// lease, serves the lease's inputs, takes its heartbeats and its output, and loses a lease whose
// worker stopped answering. The pipeline sees a `RemoteProcess` behind the spawner seam, so its
// in-pass checks, attempt log and stall guard work as for a local ffmpeg. The scheduler decides
// which encodes go to a worker: it grants a worker's slot (`slots()`, engine/remote/slots.ts), and
// the encode spawned for that slot comes here as a lease.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, constants, statSync } from 'node:fs';
import { open, realpath, statfs } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { FfmpegCapabilitiesSchema } from '@transcoda/contract';
import type { EncodeSlot } from '../../capabilities/devices.ts';
import type { Database } from '../../db/open.ts';
import { listLibraries } from '../../db/repos/libraries.ts';
import {
  endLease,
  extendLease,
  findLease,
  insertLease,
  loseLiveLeases,
} from '../../db/repos/worker-leases.ts';
import {
  findWorker,
  listWorkers,
  recordWorkerHello,
  touchWorker,
  type WorkerRow,
} from '../../db/repos/workers.ts';
import type { Logger } from '../../platform/logger.ts';
import type {
  EncodeSpawn,
  ProcessSpawner,
  RunnerProcess,
  SpawnOptions,
} from '../encode/process.ts';
import { isWithin } from '../files/paths.ts';
import {
  type Command,
  type HeartbeatBody,
  type HeartbeatReply,
  type HelloBody,
  type HelloReply,
  LEASE_POLL_MS,
  LEASE_TTL_MS,
  type Lease,
  MAX_LINE,
} from './protocol.ts';
import { RemoteProcess } from './remote-process.ts';
import { remoteSlots } from './slots.ts';
import { receiveFile } from './upload.ts';

export interface WorkerHubDeps {
  db: Database;
  now: () => Date;
  log: Logger;
  /** The server's version: a worker gets leases only with exactly this one. */
  version: string;
  transcodeDir: string;
  /** How long a lease request waits for an offer (default LEASE_POLL_MS). */
  pollMs?: number;
  /** How often expired leases are looked for once started (default 5 s). */
  sweepMs?: number;
  /** Free bytes where an output lands (default: statfs). */
  freeBytes?: (dir: string) => Promise<number>;
}

/** An upload is refused above twice the inputs, or 100 MB for small ones. */
const MIN_UPLOAD_CAP = 100_000_000;
/** Log text a lease may add to the job log: past this, its lines are dropped. */
const MAX_LOG_BYTES = 64 * 1024 * 1024;
const READ_CHUNK = 1024 * 1024;
const OPEN_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/** One encode on a worker, while its lease is live. */
interface Remote {
  lease: Lease;
  workerId: string;
  files: EncodeSpawn['files'];
  opts: SpawnOptions;
  proc: RemoteProcess;
  /** Handed out to the worker (by a lease request). */
  delivered: boolean;
  /** The sha-256 of each input, once one whole send of it finished. */
  inputSha: (string | null)[];
  /** ffmpeg exited 0 there: the output is to come. */
  exited: boolean;
  uploading: boolean;
  logBytes: number;
}

export type HeartbeatResult = { status: 200; reply: HeartbeatReply } | { status: 410 };

export type InputResult =
  { status: 200; body: ReadableStream<Uint8Array>; size: number } | { status: 404 | 410 };

export interface UploadResult {
  status: 200 | 400 | 409 | 410 | 413 | 507;
  message: string;
}

/** A worker's line for the job log: control characters out, cut to MAX_LINE. */
export function cleanLine(line: string): string {
  let out = '';
  for (const ch of line) {
    const c = ch.codePointAt(0) ?? 0;
    out += c === 9 || (c >= 32 && c !== 127 && !(c >= 0x80 && c < 0xa0)) ? ch : ' ';
    if (out.length >= MAX_LINE) break;
  }
  return out.slice(0, MAX_LINE);
}

export class WorkerHub {
  private readonly remotes = new Map<string, Remote>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private timer: NodeJS.Timeout | null = null;
  private readonly slotListeners: (() => void)[] = [];

  constructor(private readonly deps: WorkerHubDeps) {
    // A lease still live belongs to a server process that is gone: its worker hears 410.
    const lost = loseLiveLeases(deps.db, deps.now().toISOString());
    if (lost > 0) deps.log.warn({ msg: 'remote encodes lost at start', leases: lost });
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), this.deps.sweepMs ?? 5000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const set of this.waiters.values()) for (const wake of set) wake();
  }

  /** Called when a worker may have slots to give (a hello, a lease request): the scheduler looks. */
  onSlots(listener: () => void): void {
    this.slotListeners.push(listener);
  }

  /** The online workers' encode slots, for the scheduler (after this server's own). */
  slots(): EncodeSlot[] {
    return remoteSlots(listWorkers(this.deps.db), this.deps.version, this.deps.now());
  }

  /** A spawner that sends an encode granted a worker's slot to that worker, and the rest to `local`. */
  spawner(local: ProcessSpawner): ProcessSpawner {
    return {
      spawn: (file, args, opts) => {
        const workerId = opts.encode?.workerId;
        if (!opts.encode || workerId === undefined) return local.spawn(file, args, opts);
        return this.offer(workerId, opts.encode, opts);
      },
    };
  }

  /** The live lease ids, for tests and the log. */
  liveLeases(): string[] {
    return [...this.remotes.keys()];
  }

  hello(worker: WorkerRow, body: HelloBody): HelloReply {
    const caps = FfmpegCapabilitiesSchema.safeParse(body.capabilities);
    const at = this.deps.now().toISOString();
    if (caps.success) {
      recordWorkerHello(this.deps.db, worker.id, {
        appVersion: body.appVersion,
        ffmpegVersion: body.ffmpegVersion,
        capabilities: caps.data,
        encodeSlots: body.encodeSlots,
        at,
      });
    } else {
      touchWorker(this.deps.db, worker.id, at);
    }
    const reason = !caps.success
      ? 'its ffmpeg probe could not be read'
      : body.appVersion !== this.deps.version
        ? `it runs Transcoda ${body.appVersion}; the server runs ${this.deps.version}`
        : !worker.enabled
          ? 'it is disabled in Settings'
          : null;
    this.deps.log.info({
      msg: 'worker hello',
      worker: worker.name,
      accepted: reason === null,
      ...(reason ? { reason } : {}),
    });
    if (reason === null) this.slotsChanged();
    return { accepted: reason === null, reason, serverVersion: this.deps.version };
  }

  /**
   * The worker's next lease: one waiting now, or the first offered within the poll window; null
   * when none came or the worker is disabled. `hello`: its last hello was from another version, so
   * it must say hello again (the server was updated under it).
   */
  async poll(
    worker: WorkerRow,
    freeSlots: number,
    signal: AbortSignal,
  ): Promise<Lease | null | 'hello'> {
    touchWorker(this.deps.db, worker.id, this.deps.now().toISOString());
    if (worker.appVersion !== this.deps.version) return 'hello';
    // A worker back online (or with a slot free again) may take a job that is waiting.
    if (worker.enabled && freeSlots > 0) this.slotsChanged();
    // Its row as it is when a lease is handed over: one disabled (or updated away) since the
    // request came in gets none, though a lease it already runs may finish.
    const take = () => {
      const now = findWorker(this.deps.db, worker.id);
      const may = now?.enabled && now.appVersion === this.deps.version && freeSlots > 0;
      return may ? this.take(worker.id) : null;
    };
    const first = take();
    if (first || signal.aborted) return first;
    await new Promise<void>((resolve) => {
      const set = this.waiters.get(worker.id) ?? new Set();
      this.waiters.set(worker.id, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, this.deps.pollMs ?? LEASE_POLL_MS);
      signal.addEventListener('abort', done);
      set.add(done);
    });
    return signal.aborted ? null : take();
  }

  /** An input of a live lease, as a stream hashed while it is read. */
  async input(worker: WorkerRow, leaseId: string, index: number): Promise<InputResult> {
    const remote = this.liveRemote(worker, leaseId);
    if (!remote) return { status: 410 };
    const path = remote.files.inputs[index];
    if (path === undefined) return { status: 404 };
    const real = await this.readablePath(remote.lease.jobId, path);
    if (real === null) {
      this.deps.log.warn({ msg: 'worker input refused: outside the library', lease: leaseId });
      return { status: 404 };
    }
    let fh: Awaited<ReturnType<typeof open>>;
    try {
      fh = await open(real, OPEN_READ);
    } catch {
      return { status: 404 };
    }
    const size = (await fh.stat()).size;
    const hash = createHash('sha256');
    let sent = 0;
    const buf = Buffer.alloc(READ_CHUNK);
    const body = new ReadableStream<Uint8Array>({
      pull: async (ctl) => {
        const { bytesRead } = await fh.read(buf, 0, buf.length, sent);
        if (bytesRead === 0) {
          // The file shrank under the send: no sha-256, so the worker's check fails.
          await fh.close();
          ctl.close();
          return;
        }
        const chunk = Buffer.from(buf.subarray(0, bytesRead));
        sent += bytesRead;
        hash.update(chunk);
        ctl.enqueue(chunk);
        // The whole file is queued: a client that stops at Content-Length never pulls again.
        if (sent >= size) {
          // Before the close: the worker may have the last bytes and ask for the hash already.
          remote.inputSha[index] = hash.digest('hex');
          await fh.close();
          ctl.close();
        }
      },
      cancel: async () => {
        await fh.close().catch(() => {});
      },
    });
    return { status: 200, body, size };
  }

  heartbeat(worker: WorkerRow, leaseId: string, body: HeartbeatBody): HeartbeatResult {
    const at = this.deps.now();
    const row = findLease(this.deps.db, leaseId);
    if (!row || row.workerId !== worker.id) return { status: 410 };
    touchWorker(this.deps.db, worker.id, at.toISOString());
    if (row.state === 'cancelled') {
      return { status: 200, reply: { command: 'cancel', expiresAt: row.expiresAt, inputs: [] } };
    }
    const remote = this.remotes.get(leaseId);
    if (row.state !== 'live' || !remote) return { status: 410 };
    const expiresAt = new Date(at.getTime() + LEASE_TTL_MS).toISOString();
    extendLease(this.deps.db, leaseId, expiresAt);
    remote.lease.expiresAt = expiresAt;
    this.deliver(remote, body);
    if (body.failed !== undefined) {
      // Not ffmpeg's answer: the worker could not run it (a transfer that kept failing), which
      // counts as a lost worker.
      this.end(remote, 'lost', {
        code: null,
        signal: null,
        lost: `the worker gave up: ${cleanLine(body.failed)}`,
      });
    } else if (body.exit) {
      const { code, signal } = body.exit;
      if (code === 0 && signal === null) remote.exited = true;
      else this.end(remote, 'released', { code, signal });
    }
    const command: Command = remote.proc.settled
      ? 'continue'
      : remote.proc.wantPaused && !body.paused
        ? 'pause'
        : !remote.proc.wantPaused && body.paused
          ? 'resume'
          : 'continue';
    return {
      status: 200,
      reply: {
        command,
        expiresAt,
        inputs: remote.inputSha.map((sha256, index) => ({ index, sha256 })),
      },
    };
  }

  /** The finished output: into `<output>.part`, checked, then over the output path. */
  async upload(
    worker: WorkerRow,
    leaseId: string,
    req: { length: number | null; sha256: string | null; body: ReadableStream<Uint8Array> | null },
  ): Promise<UploadResult> {
    const row = findLease(this.deps.db, leaseId);
    if (row && row.workerId === worker.id && row.state === 'uploaded') {
      return { status: 409, message: 'The output was already accepted' };
    }
    const remote = this.liveRemote(worker, leaseId);
    if (!remote) return { status: 410, message: 'The lease is not live' };
    if (!remote.exited) return { status: 409, message: 'ffmpeg has not reported a clean exit' };
    if (remote.uploading) return { status: 409, message: 'An upload is already running' };
    if (req.length === null || req.sha256 === null || req.body === null) {
      return { status: 400, message: 'Content-Length and X-Content-SHA256 are required' };
    }
    const inputs = remote.lease.inputs.reduce((n, i) => n + i.size, 0);
    if (req.length > Math.max(2 * inputs, MIN_UPLOAD_CAP)) {
      return { status: 413, message: 'The output is larger than this encode can write' };
    }
    const dir = dirname(remote.files.output);
    const free = await (this.deps.freeBytes ?? freeBytesOf)(dir).catch(() => 0);
    if (free < req.length) return { status: 507, message: 'Not enough scratch space' };
    remote.uploading = true;
    try {
      // The part file is the lease's own, and the output is replaced only while the lease is
      // live: a late upload of a lost lease never touches the next attempt's files.
      const got = await receiveFile(req.body, remote.files.output, req.length, req.sha256, {
        part: `${remote.files.output}.${leaseId}.part`,
        mayCommit: () => !remote.proc.settled,
      });
      if (!got.ok && got.reason === 'stale')
        return { status: 410, message: 'The lease is not live' };
      if (!got.ok) return { status: 400, message: `Upload refused: ${got.detail}` };
      // Lost while the rename ran: never accepted. The file stays; the next attempt overwrites it.
      if (remote.proc.settled) return { status: 410, message: 'The lease is not live' };
      this.end(remote, 'uploaded', { code: 0, signal: null });
      return { status: 200, message: 'Accepted' };
    } catch (err) {
      if (remote.proc.settled) return { status: 410, message: 'The lease is not live' };
      throw err;
    } finally {
      remote.uploading = false;
    }
  }

  /** Loses every live lease past its expiry, or whose row is gone (the worker was removed). */
  sweep(): void {
    const now = this.deps.now();
    for (const remote of [...this.remotes.values()]) {
      const row = findLease(this.deps.db, remote.lease.leaseId);
      if (row?.state !== 'live') {
        this.end(remote, null, {
          code: null,
          signal: null,
          lost: row ? 'the lease ended' : 'the worker was removed',
        });
      } else if (Date.parse(row.expiresAt) <= now.getTime()) {
        this.deps.log.warn({ msg: 'worker stopped answering', lease: row.id, job: row.jobId });
        this.end(remote, 'lost', {
          code: null,
          signal: null,
          lost: 'the worker stopped answering',
        });
      }
    }
  }

  private offer(workerId: string, encode: EncodeSpawn, opts: SpawnOptions): RunnerProcess {
    const at = this.deps.now();
    const leaseId = randomUUID();
    const proc = new RemoteProcess(() => {
      endLease(this.deps.db, leaseId, 'cancelled', this.deps.now().toISOString());
      this.remotes.delete(leaseId);
    });
    // A lease this server cannot make fails as a start failure (never as a lost worker).
    let sizes: number[];
    try {
      sizes = encode.files.inputs.map((f) => statSync(f).size);
    } catch (err) {
      proc.fail(new Error(`an input could not be read: ${String(err)}`));
      return proc;
    }
    if (!isWithin(encode.files.output, join(this.deps.transcodeDir, encode.jobId))) {
      proc.fail(new Error('the output is not in the job folder'));
      return proc;
    }
    const expiresAt = new Date(at.getTime() + LEASE_TTL_MS).toISOString();
    const lease: Lease = {
      leaseId,
      jobId: encode.jobId,
      attempt: encode.attempt,
      expiresAt,
      args: [...encode.args],
      inputs: encode.files.inputs.map((f, index) => ({
        index,
        size: sizes[index] ?? 0,
        ext: extOf(f),
      })),
      outputExt: extOf(encode.files.output),
    };
    try {
      insertLease(this.deps.db, {
        id: leaseId,
        workerId,
        jobId: encode.jobId,
        attempt: encode.attempt,
        slot: encode.slot,
        expiresAt,
        createdAt: at.toISOString(),
      });
    } catch (err) {
      proc.fail(new Error(`no lease: ${String(err)}`));
      return proc;
    }
    this.remotes.set(leaseId, {
      lease,
      workerId,
      files: encode.files,
      opts,
      proc,
      delivered: false,
      inputSha: encode.files.inputs.map(() => null),
      exited: false,
      uploading: false,
      logBytes: 0,
    });
    for (const wake of this.waiters.get(workerId) ?? []) wake();
    return proc;
  }

  private slotsChanged(): void {
    for (const listener of this.slotListeners) {
      try {
        listener();
      } catch (err) {
        this.deps.log.error({ msg: 'slot listener failed', error: String(err) });
      }
    }
  }

  private take(workerId: string): Lease | null {
    for (const remote of this.remotes.values()) {
      if (remote.workerId !== workerId || remote.delivered) continue;
      remote.delivered = true;
      const expiresAt = new Date(this.deps.now().getTime() + LEASE_TTL_MS).toISOString();
      extendLease(this.deps.db, remote.lease.leaseId, expiresAt);
      remote.lease.expiresAt = expiresAt;
      return { ...remote.lease };
    }
    return null;
  }

  private liveRemote(worker: WorkerRow, leaseId: string): Remote | null {
    const remote = this.remotes.get(leaseId);
    if (!remote || remote.workerId !== worker.id) return null;
    const row = findLease(this.deps.db, leaseId);
    return row?.state === 'live' ? remote : null;
  }

  /** The progress and lines of a heartbeat, in order, to the pipeline and the job log. */
  private deliver(remote: Remote, body: HeartbeatBody): void {
    const { opts } = remote;
    let text = '';
    for (const e of body.events) {
      if ('progress' in e) {
        try {
          const { frames, ...rest } = e.progress;
          opts.onProgress(frames === undefined ? rest : { ...rest, frames });
        } catch (err) {
          opts.log?.error({ msg: 'progress callback failed', error: String(err) });
        }
        continue;
      }
      const line = cleanLine(e.line);
      if (remote.logBytes + line.length + 1 > MAX_LOG_BYTES) continue;
      remote.logBytes += line.length + 1;
      text += `${line}\n`;
      try {
        opts.onStderrLine?.(line);
      } catch (err) {
        opts.log?.error({ msg: 'stderr callback failed', error: String(err) });
      }
    }
    if (text === '') return;
    try {
      appendFileSync(opts.logPath, text);
    } catch (err) {
      opts.log?.warn({ msg: 'worker log lines not written', error: String(err) });
    }
  }

  /** Ends the lease (unless `state` is null: it already ended) and settles its process. */
  private end(
    remote: Remote,
    state: 'uploaded' | 'released' | 'lost' | null,
    result: Parameters<RemoteProcess['settle']>[0],
  ): void {
    const id = remote.lease.leaseId;
    if (state) endLease(this.deps.db, id, state, this.deps.now().toISOString());
    this.remotes.delete(id);
    remote.proc.settle(result);
  }

  /** The real path of an input, when it is in a library or the job's own folder; else null. */
  private async readablePath(jobId: string, path: string): Promise<string | null> {
    const real = await realpath(path).catch(() => null);
    if (real === null) return null;
    const roots = [
      join(this.deps.transcodeDir, jobId),
      ...listLibraries(this.deps.db).map((l) => l.path),
    ];
    for (const root of roots) {
      const r = await realpath(root).catch(() => null);
      if (r !== null && isWithin(real, r)) return real;
    }
    return null;
  }
}

function extOf(path: string): string {
  const e = extname(path).slice(1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(e) ? e : '';
}

async function freeBytesOf(dir: string): Promise<number> {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
}
