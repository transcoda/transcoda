// Linux-only checks around running plugin hosts as another user. A leaf module: it imports only
// node built-ins and a type (config.ts's ConfigError would make an import cycle).
import * as nodeFs from 'node:fs/promises';
import { CHOOM_PATH, HOST_NICE, HOST_OOM_SCORE_ADJ, NICE_PATH } from '@transcoda/shared';
import type { PluginIsolation } from '../../platform/config.ts';

/** Raised at start when isolation is configured but cannot work; the server stops (never same-uid). */
export class IsolationError extends Error {
  override readonly name = 'IsolationError';
}

/** CAP_KILL (5), CAP_SETGID (6), CAP_SETUID (7). */
export const REQUIRED_CAPS = (1n << 5n) | (1n << 6n) | (1n << 7n);

type CapField = 'CapEff' | 'CapPrm' | 'CapAmb' | 'CapBnd';

function capsText(status: string, field: CapField): string {
  return new RegExp(`^${field}:\\s*([0-9a-fA-F]+)\\s*$`, 'm').exec(status)?.[1] ?? '';
}

/** One capability mask of a `/proc/<pid>/status` text (0 when the line is missing). */
export function capsFromStatus(status: string, field: CapField): bigint {
  const hex = capsText(status, field);
  return hex === '' ? 0n : BigInt(`0x${hex}`);
}

type IsolationFs = Pick<typeof nodeFs, 'readFile' | 'access' | 'stat'>;

export async function assertIsolationUsable(
  iso: PluginIsolation,
  fs: IsolationFs = nodeFs,
): Promise<void> {
  const status = await fs.readFile('/proc/self/status', 'utf8').catch(() => '');
  if ((capsFromStatus(status, 'CapEff') & REQUIRED_CAPS) !== REQUIRED_CAPS) {
    throw new IsolationError(
      "plugin isolation needs CAP_SETUID, CAP_SETGID and CAP_KILL; start the container as root with the compose file's cap_add list",
    );
  }
  for (const [name, path] of [
    ['setpriv', iso.setprivPath],
    ['nice', NICE_PATH],
    ['choom', CHOOM_PATH],
  ] as const) {
    try {
      await fs.access(path, nodeFs.constants.X_OK);
    } catch {
      throw new IsolationError(`plugin isolation: ${name} not found at ${path}`);
    }
  }
  try {
    const st = await fs.stat(iso.runDir);
    if (!st.isDirectory()) throw new Error('not a directory');
    await fs.access(iso.runDir, nodeFs.constants.W_OK | nodeFs.constants.X_OK);
  } catch {
    throw new IsolationError(
      `plugin isolation: ${iso.runDir} is not a writable directory (mount a tmpfs at /run/transcoda)`,
    );
  }
}

export interface ProcessIdentity {
  uid: number;
  gid: number;
  capEff: string;
  capPrm: string;
  capAmb: string;
  noNewPrivs: number;
  /** The niceness (`/proc/<pid>/stat`, field 19). */
  nice: number;
  /** `/proc/<pid>/oom_score_adj`. */
  oomScoreAdj: number;
}

/** Field 19 of a `/proc/<pid>/stat` line (counted after the command, which may hold spaces). */
function niceFromStat(stat: string): number {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(fields[16] ?? Number.NaN);
}

/** What the OS says a process is (Linux `/proc/<pid>/status`); null elsewhere or when unreadable. */
export async function processIdentity(
  pid: number | undefined,
  deps: { platform?: NodeJS.Platform; readFile?: (path: string) => Promise<string> } = {},
): Promise<ProcessIdentity | null> {
  if ((deps.platform ?? process.platform) !== 'linux' || pid === undefined) return null;
  const read = deps.readFile ?? ((p: string) => nodeFs.readFile(p, 'utf8'));
  let status: string;
  let stat: string;
  let oom: string;
  try {
    [status, stat, oom] = await Promise.all([
      read(`/proc/${pid}/status`),
      read(`/proc/${pid}/stat`),
      read(`/proc/${pid}/oom_score_adj`),
    ]);
  } catch {
    return null;
  }
  const id = (field: 'Uid' | 'Gid'): number =>
    Number(new RegExp(`^${field}:\\s*(\\d+)`, 'm').exec(status)?.[1] ?? Number.NaN);
  const caps = (field: CapField): string => capsText(status, field).toLowerCase();
  const uid = id('Uid');
  const gid = id('Gid');
  const noNewPrivs = Number(/^NoNewPrivs:\s*(\d+)/m.exec(status)?.[1] ?? Number.NaN);
  const nice = niceFromStat(stat);
  const oomScoreAdj = /^\s*-?\d+\s*$/.test(oom) ? Number(oom) : Number.NaN;
  if ([uid, gid, noNewPrivs, nice, oomScoreAdj].some((n) => !Number.isInteger(n))) return null;
  return {
    uid,
    gid,
    capEff: caps('CapEff'),
    capPrm: caps('CapPrm'),
    capAmb: caps('CapAmb'),
    noNewPrivs,
    nice,
    oomScoreAdj,
  };
}

const ZERO_CAPS = '0000000000000000';

/**
 * Why a running host is not the isolated process it should be (first wrong field), or null. Fails
 * closed: an unreadable identity or a missing capability line is a violation.
 */
export function isolationViolation(
  id: ProcessIdentity | null,
  iso: PluginIsolation,
): string | null {
  if (id === null) return 'identity expected readable, got unreadable';
  if (id.uid !== iso.uid) return `uid expected ${iso.uid}, got ${id.uid}`;
  if (id.gid !== iso.gid) return `gid expected ${iso.gid}, got ${id.gid}`;
  for (const field of ['capEff', 'capPrm', 'capAmb'] as const) {
    const hex = id[field];
    if (!/^[0-9a-f]+$/.test(hex) || BigInt(`0x${hex}`) !== 0n) {
      return `${field} expected ${ZERO_CAPS}, got ${hex}`;
    }
  }
  if (id.noNewPrivs !== 1) return `noNewPrivs expected 1, got ${id.noNewPrivs}`;
  // `nice -n` adds to the server's own niceness, so a server started niced gives more.
  if (id.nice < HOST_NICE) return `nice expected at least ${HOST_NICE}, got ${id.nice}`;
  if (id.oomScoreAdj !== HOST_OOM_SCORE_ADJ) {
    return `oomScoreAdj expected ${HOST_OOM_SCORE_ADJ}, got ${id.oomScoreAdj}`;
  }
  return null;
}

/** Reads `/proc` for `uidInUse`; a fake in tests. */
export interface ProcFs {
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
}

const procFs: ProcFs = {
  readdir: (path) => nodeFs.readdir(path),
  readFile: (path) => nodeFs.readFile(path, 'utf8'),
};

/**
 * Whether any process runs under `uid` as its real, effective, saved or filesystem uid (Linux
 * `/proc/<pid>/status`, zombies included). Fails closed: an unreadable `/proc` or status counts as
 * in use; a process that ended during the scan does not.
 */
export async function uidInUse(uid: number, fs: ProcFs = procFs): Promise<boolean> {
  let entries: string[];
  try {
    entries = await fs.readdir('/proc');
  } catch {
    return true;
  }
  const found = await Promise.all(
    entries
      .filter((name) => /^\d+$/.test(name))
      .map(async (pid) => {
        let status: string;
        try {
          status = await fs.readFile(`/proc/${pid}/status`);
        } catch (e) {
          const code = (e as { code?: unknown }).code;
          return !(code === 'ENOENT' || code === 'ESRCH');
        }
        const ids = /^Uid:\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m.exec(status);
        return ids === null || ids.slice(1).some((n) => Number(n) === uid);
      }),
  );
  return found.includes(true);
}

/** How often, and how far apart, `release` looks for processes left under a uid. */
export const RELEASE_CHECKS = 5;
export const RELEASE_WAIT_MS = 200;

export interface HostUidsDeps {
  /** Whether any process still runs under `uid` (default `uidInUse`, a scan of `/proc`). */
  inUse?: (uid: number) => Promise<boolean>;
  /** Waits between two checks (default a timer). */
  wait?: (ms: number) => Promise<void>;
  /** Told once when a uid is kept out of the range because processes still run under it. */
  onHeld?: (uid: number) => void;
}

/**
 * One uid per running host, from `iso.uid` to `iso.uid + uidCount - 1`, lowest free first, so no
 * host can signal another: a process may signal only processes of its own uid. With one uid (or
 * no count) every host shares `iso.uid`, as before the range existed.
 *
 * A uid goes back to the range only once no process at all runs under it, so a process a host
 * left behind never shares a uid with the next plugin. Hosts cannot start processes, so none is
 * expected; if one stays, its uid is kept out of the range until the server restarts. Leftovers are
 * not killed: a pid read from `/proc` can be reused before the signal lands, and the server may
 * signal any process.
 */
export class HostUids {
  private readonly taken = new Set<number>();
  private readonly held = new Set<number>();
  /** Releases still looking at `/proc`; their uids stay taken until they settle. */
  private readonly pending = new Map<number, Promise<void>>();

  constructor(
    private readonly iso: PluginIsolation,
    private readonly deps: HostUidsDeps = {},
  ) {}

  get count(): number {
    return Math.max(1, this.iso.uidCount ?? 1);
  }

  /** Uids kept out of the range because a process still ran under them after their host. */
  get heldUids(): number[] {
    return [...this.held];
  }

  /** Whether a release is still looking for processes under its uid. */
  get releasing(): boolean {
    return this.pending.size > 0;
  }

  /** Resolves once every release in progress has freed or held its uid. */
  async settled(): Promise<void> {
    await Promise.all(this.pending.values());
  }

  /** The isolation for one more host, or null when every uid is in use; `release` gives it back. */
  take(): PluginIsolation | null {
    if (this.count === 1) return this.iso;
    for (let uid = this.iso.uid; uid < this.iso.uid + this.count; uid += 1) {
      if (this.taken.has(uid)) continue;
      this.taken.add(uid);
      return { ...this.iso, uid };
    }
    return null;
  }

  /**
   * Call once the host that had `uid` has exited, never before. The uid is free for the next host
   * once no process runs under it; after RELEASE_CHECKS looks it stays taken for good (`onHeld`).
   */
  release(uid: number): Promise<void> {
    if (this.count === 1 || !this.taken.has(uid) || this.held.has(uid)) return Promise.resolve();
    const running = this.pending.get(uid);
    if (running !== undefined) return running;
    const done = this.check(uid).finally(() => this.pending.delete(uid));
    this.pending.set(uid, done);
    return done;
  }

  private async check(uid: number): Promise<void> {
    const inUse = this.deps.inUse ?? ((u: number) => uidInUse(u));
    const wait =
      this.deps.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    for (let check = 1; check <= RELEASE_CHECKS; check += 1) {
      const busy = await inUse(uid).catch(() => true);
      if (!busy) {
        this.taken.delete(uid);
        return;
      }
      if (check < RELEASE_CHECKS) await wait(RELEASE_WAIT_MS);
    }
    this.held.add(uid);
    this.deps.onHeld?.(uid);
  }
}
