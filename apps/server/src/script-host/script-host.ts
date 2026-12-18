// The server side of the Script node's sandbox (docs/dev/scripts.md): starts the script host
// process the way the plugin supervisor starts a plugin host (plugins/runtime/process.ts: setpriv
// to a plugin user of its own, no capabilities, niced, first in line for the OOM killer, a framed
// fd 3 channel, only PATH and NODE_ENV), checks its identity, queues runs one at a time, and
// replaces the process after `recycleAfter` runs, after a run that overran its watchdog, after a
// crash, when its resident memory passes `maxRssMb` (QuickJS's WebAssembly memory lives outside the
// V8 heap cap) and whenever the host asks to be replaced. Nothing carries over from one run to the next.
import { HOST_ENV_KEYS, SCRIPT_LIMITS, type ScriptRunResult } from '@transcoda/shared';
import type { ScriptRunInput } from '../nodes/core-tools.ts';
import type { PluginIsolation } from '../platform/config.ts';
import type { Logger } from '../platform/logger.ts';
import {
  isolationViolation,
  type ProcessIdentity,
  processIdentity,
} from '../plugins/runtime/isolation.ts';
import {
  type ChildLike,
  defaultRssOf,
  type ForkOptions,
  forkHost,
} from '../plugins/runtime/process.ts';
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
export const RECYCLE_AFTER_RUNS = 50;
/**
 * The resident memory past which the host is replaced: checked after every run, and every
 * `RSS_POLL_MS` while one runs (killing it). The V8 heap (96 MB) plus one run's QuickJS memory
 * (32 MB) and Node itself stay well below it.
 */
export const MAX_RSS_MB = 256;
const RSS_POLL_MS = 500;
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
  /** Reads a process's resident memory in bytes (tests; default `defaultRssOf`). */
  rssOf?: (pid: number) => Promise<number | null>;
  maxRssMb?: number;
  limits?: ScriptRunLimits;
  startTimeoutMs?: number;
}

/**
 * The node flags of the script host: read its own file, nothing else, no code from strings.
 * `--expose-gc` lets the host collect each run's WebAssembly memory once it has answered (host.ts);
 * QuickJS scripts never see host globals.
 */
export function scriptHostExecArgv(hostPath: string): string[] {
  if (/[,*]/.test(hostPath)) throw new Error(`path may not contain ',' or '*': ${hostPath}`);
  return [
    '--permission',
    `--allow-fs-read=${hostPath}`,
    '--disallow-code-generation-from-strings',
    `--max-old-space-size=${HOST_HEAP_MB}`,
    '--expose-gc',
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
  /** Set when the RSS watchdog killed it: the resident memory it had, in MB. */
  rssKilledMb?: number;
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
      entry: input.entry,
      facts: JSON.stringify(input.facts),
      params: JSON.stringify(input.params),
      limits,
    };
    const started = Date.now();
    r.child.stdout?.resume();
    const answer = await new Promise<{ result: ScriptRunResult; recycle: boolean }>((resolve) => {
      // The RSS watchdog: a host past maxRssMb is killed mid-run; its exit settles the run.
      const poll = setInterval(() => {
        void this.overRss(r).then((mb) => {
          if (mb === null || r.dead) return;
          r.rssKilledMb = mb;
          void this.kill(r);
        });
      }, RSS_POLL_MS);
      poll.unref();
      const settle = (result: ScriptRunResult, recycle: boolean) => {
        clearTimeout(timer);
        clearInterval(poll);
        resolve({ result, recycle });
      };
      const timer = setTimeout(() => {
        r.waiting.delete(id);
        const error = `the script ran out of time (${limits.cpuMs} ms)`;
        settle({ ok: false, kind: 'timeout', error, log: [], ms: Date.now() - started }, true);
      }, limits.cpuMs + WATCHDOG_GRACE_MS);
      r.waiting.set(id, settle);
      try {
        r.child.send(message);
      } catch {
        r.waiting.delete(id);
        settle(failure('the script sandbox stopped'), true);
      }
    });
    r.runs += 1;
    const rssMb = r.dead ? null : await this.overRss(r);
    if (rssMb !== null)
      this.deps.log.warn({ msg: 'script host over its memory cap; replacing it', rssMb });
    if (
      rssMb !== null ||
      answer.recycle ||
      r.dead ||
      r.runs >= (this.deps.recycleAfter ?? RECYCLE_AFTER_RUNS)
    ) {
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
        const stopped =
          r.rssKilledMb === undefined
            ? failure(`the script sandbox stopped (${signal ?? `exit code ${code ?? 'unknown'}`})`)
            : ({
                ...failure(`the script sandbox ran out of memory (rss ${r.rssKilledMb} MB)`),
                kind: 'memory',
              } as const);
        for (const settle of r.waiting.values()) settle(stopped, true);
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

  /** The host's resident memory in MB when it is past maxRssMb, else null. */
  private async overRss(r: Running): Promise<number | null> {
    const pid = r.child.pid;
    if (pid === undefined) return null;
    const bytes = await (this.deps.rssOf ?? defaultRssOf)(pid).catch(() => null);
    const max = (this.deps.maxRssMb ?? MAX_RSS_MB) * 1024 * 1024;
    return bytes !== null && bytes > max ? Math.round(bytes / 1_000_000) : null;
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
