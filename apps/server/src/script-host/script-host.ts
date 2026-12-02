// The server side of the Script node's sandbox (docs/dev/scripts.md): starts the script host
// process the way the plugin supervisor starts a plugin host (plugins/runtime/process.ts: setpriv
// to a plugin user of its own, no capabilities, niced, first in line for the OOM killer, a framed
// fd 3 channel, only PATH and NODE_ENV), checks its identity, queues runs one at a time, and
// replaces the process after `recycleAfter` runs, after a run that overran its watchdog, after a
// crash and whenever the host asks to be replaced. Nothing carries over from one run to the next.
import { HOST_ENV_KEYS, SCRIPT_LIMITS, type ScriptRunResult } from '@transcoda/shared';
import type { ScriptRunInput } from '../nodes/core-tools.ts';
import type { PluginIsolation } from '../platform/config.ts';
import type { Logger } from '../platform/logger.ts';
import {
  isolationViolation,
  type ProcessIdentity,
  processIdentity,
} from '../plugins/runtime/isolation.ts';
import { type ChildLike, type ForkOptions, forkHost } from '../plugins/runtime/process.ts';
import {
  SCRIPT_PROTOCOL_VERSION,
  ScriptHostMessageSchema,
  type ScriptRunLimits,
  type ScriptRunMessage,
} from './protocol.ts';

/** The limits every run gets (SCRIPT_LIMITS, docs/script-node.md "Limits"). */
export const RUN_LIMITS: ScriptRunLimits = {
  cpuMs: SCRIPT_LIMITS.cpuMs,
  memoryMb: SCRIPT_LIMITS.memoryMb,
  stackKb: SCRIPT_LIMITS.stackKb,
  maxLogLines: SCRIPT_LIMITS.maxLogLines,
  maxLogLineChars: SCRIPT_LIMITS.maxLogLineChars,
  maxReasonChars: SCRIPT_LIMITS.maxReasonChars,
  maxResultBytes: SCRIPT_LIMITS.maxResultBytes,
};

/** Runs before the process is replaced (a fresh one costs about 50 ms). */
export const RECYCLE_AFTER_RUNS = 200;
/** The V8 heap of the host; QuickJS's memory is its own WebAssembly memory, capped per run. */
const HOST_HEAP_MB = 96;
const START_TIMEOUT_MS = 15_000;
/** How long past the CPU limit a run may take before the process is killed. */
const WATCHDOG_GRACE_MS = 2_000;

/** Hands out the plugin users (plugins/runtime/isolation.ts `HostUids`, shared with plugin hosts). */
export interface HostUserPool {
  take(): PluginIsolation | null;
  release(uid: number): Promise<void>;
}

export interface ScriptHostDeps {
  /** The built `script-host.js` (TRANSCODA_SCRIPT_HOST). */
  hostPath: string;
  /** With isolation: the plugin users the host runs as; null runs it as the server's user. */
  users: HostUserPool | null;
  log: Logger;
  /** Starts the process (tests; default `forkHost`). */
  fork?: (opts: ForkOptions) => ChildLike;
  /** Reads a running host's identity (tests; default `/proc`). */
  identityOf?: (pid: number | undefined) => Promise<ProcessIdentity | null>;
  recycleAfter?: number;
  limits?: ScriptRunLimits;
  startTimeoutMs?: number;
}

/** The node flags of the script host: read its own file, nothing else, no code from strings. */
export function scriptHostExecArgv(hostPath: string): string[] {
  if (/[,*]/.test(hostPath)) throw new Error(`path may not contain ',' or '*': ${hostPath}`);
  return [
    '--permission',
    `--allow-fs-read=${hostPath}`,
    '--disallow-code-generation-from-strings',
    `--max-old-space-size=${HOST_HEAP_MB}`,
  ];
}

function failure(error: string, ms = 0): ScriptRunResult {
  return { ok: false, kind: 'error', error, log: [], ms };
}

interface Running {
  child: ChildLike;
  isolation: PluginIsolation | null;
  runs: number;
  exited: Promise<void>;
  /** The answer the host owes, by run id. */
  waiting: Map<string, (result: ScriptRunResult, recycle: boolean) => void>;
  dead: boolean;
}

export class ScriptHost {
  private running: Running | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private counter = 0;
  private stopped = false;

  constructor(private readonly deps: ScriptHostDeps) {}

  /** Runs one script; never throws. Runs wait for each other. */
  run(input: ScriptRunInput): Promise<ScriptRunResult> {
    const next = this.queue.then(() => this.runNow(input));
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Stops the process (shutdown); later runs fail. */
  async stop(): Promise<void> {
    this.stopped = true;
    const r = this.running;
    this.running = null;
    if (r) await this.kill(r);
  }

  private get limits(): ScriptRunLimits {
    return this.deps.limits ?? RUN_LIMITS;
  }

  private async runNow(input: ScriptRunInput): Promise<ScriptRunResult> {
    if (this.stopped) return failure('the server is shutting down');
    let r: Running;
    try {
      r = this.running ?? (await this.start());
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.deps.log.warn({ msg: 'script host did not start', reason: why });
      return failure(`the script sandbox could not start: ${why}`);
    }
    this.counter += 1;
    const id = `run-${this.counter}`;
    const limits = this.limits;
    const message: ScriptRunMessage = {
      v: SCRIPT_PROTOCOL_VERSION,
      id,
      type: 'run',
      script: input.script,
      facts: JSON.stringify(input.facts),
      params: JSON.stringify(input.params),
      limits,
    };
    const started = Date.now();
    r.child.stdout?.resume();
    const answer = await new Promise<{ result: ScriptRunResult; recycle: boolean }>((resolve) => {
      const timer = setTimeout(() => {
        r.waiting.delete(id);
        resolve({
          result: {
            ok: false,
            kind: 'timeout',
            error: `the script ran out of time (${limits.cpuMs} ms)`,
            log: [],
            ms: Date.now() - started,
          },
          recycle: true,
        });
      }, limits.cpuMs + WATCHDOG_GRACE_MS);
      r.waiting.set(id, (result, recycle) => {
        clearTimeout(timer);
        resolve({ result, recycle });
      });
      try {
        r.child.send(message);
      } catch {
        r.waiting.delete(id);
        clearTimeout(timer);
        resolve({ result: failure('the script sandbox stopped'), recycle: true });
      }
    });
    r.runs += 1;
    if (answer.recycle || r.dead || r.runs >= (this.deps.recycleAfter ?? RECYCLE_AFTER_RUNS)) {
      if (this.running === r) this.running = null;
      await this.kill(r);
    }
    return answer.result;
  }

  private async start(): Promise<Running> {
    const users = this.deps.users;
    const isolation = users ? users.take() : null;
    if (users && isolation === null) throw new Error('no free plugin user id');
    const child = (this.deps.fork ?? forkHost)({
      hostPath: this.deps.hostPath,
      bundlePath: null,
      execArgv: scriptHostExecArgv(this.deps.hostPath),
      env: Object.fromEntries(
        HOST_ENV_KEYS.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])),
      ) as Record<string, string>,
      isolation,
    });
    let markExited: () => void = () => {};
    const exited = new Promise<void>((done) => {
      markExited = done;
    });
    const r: Running = { child, isolation, runs: 0, exited, waiting: new Map(), dead: false };
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('it did not start in time')),
        this.deps.startTimeoutMs ?? START_TIMEOUT_MS,
      );
      child.on('message', (raw: unknown) => {
        const parsed = ScriptHostMessageSchema.safeParse(raw);
        if (!parsed.success) {
          this.deps.log.warn({ msg: 'script host sent an invalid message; replacing it' });
          r.dead = true;
          for (const settle of r.waiting.values())
            settle(failure('the script sandbox misbehaved'), true);
          r.waiting.clear();
          void this.kill(r);
          return;
        }
        const m = parsed.data;
        if (m.type === 'ready') {
          clearTimeout(timer);
          resolve();
          return;
        }
        const settle = r.waiting.get(m.id);
        r.waiting.delete(m.id);
        settle?.(m.result, m.recycle === true);
      });
      child.on('bad-frame', () => {
        r.dead = true;
        for (const settle of r.waiting.values())
          settle(failure('the script sandbox misbehaved'), true);
        r.waiting.clear();
        void this.kill(r);
      });
      child.on('error', (e: Error) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('exit', (code: number | null, signal: string | null) => {
        clearTimeout(timer);
        r.dead = true;
        if (this.running === r) this.running = null;
        for (const settle of r.waiting.values()) {
          settle(
            failure(`the script sandbox stopped (${signal ?? `exit code ${code ?? 'unknown'}`})`),
            true,
          );
        }
        r.waiting.clear();
        if (isolation !== null) void users?.release(isolation.uid);
        markExited();
        reject(new Error(`it exited (${signal ?? `exit code ${code ?? 'unknown'}`})`));
      });
      child.stderr?.on('data', (chunk: Buffer | string) => {
        this.deps.log.warn({ msg: 'script host output', line: String(chunk).slice(0, 500) });
      });
    });
    try {
      await ready;
      if (isolation !== null) {
        const id = await (this.deps.identityOf ?? ((pid) => processIdentity(pid)))(child.pid);
        const why = isolationViolation(id, isolation);
        if (why !== null) throw new Error(`the script host is not isolated: ${why}`);
      }
    } catch (e) {
      await this.kill(r);
      throw e;
    }
    this.running = r;
    return r;
  }

  private async kill(r: Running): Promise<void> {
    r.dead = true;
    try {
      r.child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
    await Promise.race([r.exited, new Promise((done) => setTimeout(done, 5_000).unref())]);
  }
}
