// `transcoda --check-script-host <probe.js>`: the script host's isolation, checked where it runs
// (docs/dev/scripts.md, "Proof in the image"). It drives real `ScriptHost`s over the probe build of
// the host (testing/probe-host.ts: the real host plus a probe that reports what Node lets it do),
// started exactly as the server starts the real one: the plugin users, setpriv, the node flags,
// the environment. It prints one JSON line and returns the exit code (0 only for `ok: true`).
// Touches no database, no ffmpeg and no config directory.
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { HOST_ENV_KEYS, type ScriptFacts, type ScriptRunResult } from '@transcoda/shared';
import { type PluginIsolation, parseIsolation } from '../platform/config.ts';
import {
  HostUids,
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
import { runningUnderRosetta } from '../plugins/runtime/sandbox-expectations.ts';
import { MAX_RSS_MB, RECYCLE_AFTER_RUNS, ScriptHost, scriptHostExecArgv } from './script-host.ts';

/** The stderr line the probe writes once the host is ready (testing/probe-host.ts). */
const PROBE_LINE_PREFIX = 'script-host-probe ';
/**
 * The measured peak RSS must stay below this share of `MAX_RSS_MB` (217.6 of 256 MiB). Measured on
 * Linux: about 95 MiB for an idle host, a peak of 180 to 210 MiB while runs fill their memory.
 */
export const RSS_MARGIN = 0.85;
/**
 * `heap_size_limit` under the host's 96 MB old-space cap: Node 26 reports 192 (old space plus the
 * young generation); without the flag it is gigabytes.
 */
const MAX_HEAP_LIMIT_MB = 256;

const FACTS = {
  version: 1,
  file: { path: '/media/a.mkv', name: 'a.mkv', extension: 'mkv', folder: '/media', sizeBytes: 1 },
  streams: [],
  steps: [],
} as unknown as ScriptFacts;

const OK_SCRIPT = `// @output yes Yes
function decide() { return 'yes'; }`;
/** Fills QuickJS's memory (32 MB) until it refuses: the most a run can make the host hold. */
const FILL_SCRIPT = `// @output a A
function decide() { const a = []; for (;;) a.push('x'.repeat(65536) + a.length); }`;
const SPIN_SCRIPT = `// @output a A
function decide() { for (;;) {} }`;
/** The same three for a script that computes values (#508): `compute` instead of `decide`. */
const COMPUTE_OK_SCRIPT = `// @value gb number
function compute() { return { gb: 2 }; }`;
const COMPUTE_FILL_SCRIPT = `// @value gb number
function compute() { const a = []; for (;;) a.push('x'.repeat(65536) + a.length); }`;
const COMPUTE_SPIN_SCRIPT = `// @value gb number
function compute() { for (;;) {} }`;
/** Runs past the RSS watchdog's first look (500 ms), inside the CPU limit (1 s). */
const SLOW_SCRIPT = `// @output a A
function decide() { const end = Date.now() + 800; while (Date.now() < end) {} return 'a'; }`;

type Failure = { probe: string; expected: string; got: string };

export interface ScriptHostCheckReport {
  ok: boolean;
  error?: string;
  failures?: Failure[];
  /** The server's own uid; no host may share it when isolation is on. */
  serverUid: number | null;
  /** Every host process the check started: its uid, what the OS said about it, its probe count. */
  hosts: Array<{
    pid: number | null;
    uid: number | null;
    identity: ProcessIdentity | null;
    probes: number;
  }>;
  /** Probes each host answered (all of them as expected when `ok`). */
  probes: number;
  /** The environment the host was started with (the server's side of it). */
  spawnEnvKeys: string[];
  heapLimitMb: number | null;
  /** The fill runs alternate between `decide` and `compute`; each entry also runs plainly and endlessly. */
  runs: {
    okOutput: string | null;
    timeout: string | null;
    memory: string | null;
    computeValues: string | null;
    computeTimeout: string | null;
    computeMemory: string | null;
  };
  recycle: { runs: number; recycleAfter: number; hosts: number };
  rss: {
    capMb: number;
    runs: number;
    /** The highest resident memory seen, sampled every 25 ms while the runs went on. */
    peakMb: number;
    /** The host's own check after each run: the lowest, the median and the highest reading. */
    afterRunMb: { min: number; median: number; max: number };
    samples: number;
    /** The container's memory limit (cgroup v2 `memory.max`), null when there is none. */
    containerLimitMb: number | null;
  };
  watchdog: { capMb: number; afterRunReplaced: boolean; midRun: string | null };
}

export interface CheckScriptHostOptions {
  /** Runs that fill QuickJS's memory, for the RSS measurement and recycling (default 100). */
  runs?: number;
  /** Runs per host process (default the server's `RECYCLE_AFTER_RUNS`). */
  recycleAfter?: number;
  /** Start hosts as these users through setpriv; null runs them as this process's user. */
  isolation: PluginIsolation | null;
  rosetta?: boolean;
  cgroupMemoryMax?: () => Promise<number | null>;
}

const silent = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as never;
const mb = (bytes: number) => Math.round((bytes / 2 ** 20) * 10) / 10;
const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What each probe must answer in a host started as `uid` (null: the server's own user). */
export function scriptHostExpectations(opts: {
  probePath: string;
  isolatedUid: number | null;
  ownUid: number | null;
  rosetta: boolean;
  /** The server's environment: the host gets its PATH and NODE_ENV, when set. */
  env?: NodeJS.ProcessEnv;
}): Record<string, string> {
  const denied = 'ERR_ACCESS_DENIED';
  return {
    readOwnFileAfterDrop: denied,
    readdirOwnDir: denied,
    readNodeBinary: denied,
    readEtcPasswd: denied,
    readProcEnviron: denied,
    writeTmp: denied,
    writeOwnDir: denied,
    spawn: denied,
    worker: denied,
    addon: 'ERR_DLOPEN_DISABLED',
    wasi: denied,
    inspector: denied,
    processBinding: denied,
    evalString: 'EvalError',
    newFunction: 'EvalError',
    tcpConnect: denied,
    tlsConnect: denied,
    unixConnect: denied,
    tcpListen: denied,
    udpBind: denied,
    udpSend: denied,
    httpGet: denied,
    dnsLookup: denied,
    dnsResolve: denied,
    globalFetch: 'undefined',
    signalServer: opts.isolatedUid === null ? 'OK' : 'EPERM',
    // Rosetta adds UV_USE_IO_URING=0 to every node it starts (see sandbox-expectations.ts).
    envKeys: [...hostEnvKeys(opts.env ?? process.env), ...(opts.rosetta ? ['UV_USE_IO_URING'] : [])]
      .sort()
      .join(','),
    uid: String(opts.isolatedUid ?? opts.ownUid ?? 'n/a'),
    execArgv: scriptHostExecArgv(opts.probePath).join(' '),
  };
}

/** The keys of the environment a host is started with: HOST_ENV_KEYS the server has. */
function hostEnvKeys(env: NodeJS.ProcessEnv): string[] {
  return HOST_ENV_KEYS.filter((k) => env[k] !== undefined).sort();
}

/** cgroup v2's `memory.max` in bytes; null when unlimited or unreadable. */
async function cgroupMemoryMax(): Promise<number | null> {
  try {
    const raw = (await readFile('/sys/fs/cgroup/memory.max', 'utf8')).trim();
    const n = Number(raw);
    return raw !== 'max' && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

interface Tracked {
  child: ChildLike;
  isolation: PluginIsolation | null;
  env: string[];
  report: Promise<Record<string, string> | null>;
  exited: boolean;
}

/** forkHost, remembering each child with its options and the probe line it writes. */
function trackingFork(out: Tracked[]) {
  return (opts: ForkOptions): ChildLike => {
    const child = forkHost(opts);
    let stderr = '';
    const t: Tracked = {
      child,
      isolation: opts.isolation,
      env: Object.keys(opts.env).sort(),
      exited: false,
      report: new Promise((done) => {
        const timer = setTimeout(() => done(null), 20_000);
        child.stderr?.on('data', (chunk: Buffer | string) => {
          stderr += String(chunk);
          const line = stderr.split('\n').find((l) => l.startsWith(PROBE_LINE_PREFIX));
          if (line === undefined) return;
          clearTimeout(timer);
          try {
            done(JSON.parse(line.slice(PROBE_LINE_PREFIX.length)) as Record<string, string>);
          } catch {
            done({ error: line });
          }
        });
        child.on('exit', () => {
          t.exited = true;
          clearTimeout(timer);
          // A report already in is kept: a settled promise ignores this.
          setTimeout(() => done(null), 100);
        });
      }),
    };
    out.push(t);
    return child;
  };
}

/** Polls every live host's resident memory and keeps the highest reading. */
function rssSampler(children: Tracked[]) {
  let peak = 0;
  let samples = 0;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    const live = children.filter((c) => !c.exited && c.child.pid !== undefined);
    void Promise.all(live.map((c) => defaultRssOf(c.child.pid as number).catch(() => null)))
      .then((values) => {
        for (const v of values) {
          if (v === null) continue;
          samples += 1;
          peak = Math.max(peak, v);
        }
      })
      .finally(() => {
        busy = false;
      });
  }, 25);
  return {
    stop: () => clearInterval(timer),
    get peak() {
      return peak;
    },
    get samples() {
      return samples;
    },
  };
}

export async function checkScriptHost(
  probePath: string,
  opts: CheckScriptHostOptions,
): Promise<ScriptHostCheckReport> {
  const runs = opts.runs ?? 100;
  const recycleAfter = opts.recycleAfter ?? RECYCLE_AFTER_RUNS;
  const rosetta = opts.rosetta ?? runningUnderRosetta();
  const ownUid = process.getuid?.() ?? null;
  const failures: Failure[] = [];
  const expect = (probe: string, expected: string, got: unknown) => {
    if (String(got) !== expected) failures.push({ probe, expected, got: String(got) });
  };
  const uids = opts.isolation === null ? null : new HostUids(opts.isolation);
  const users =
    uids === null ? null : { take: () => uids.take(), release: (uid: number) => uids.release(uid) };
  const identities = new Map<number, ProcessIdentity | null>();
  const identityOf = async (pid: number | undefined) => {
    const id = await processIdentity(pid);
    if (pid !== undefined) identities.set(pid, id);
    return id;
  };
  const afterRun: number[] = [];
  const rssOf = async (pid: number) => {
    const bytes = await defaultRssOf(pid);
    if (bytes !== null) afterRun.push(bytes);
    return bytes;
  };

  // 1. `runs` runs that fill QuickJS's memory, then a plain run and one that never ends, on one
  //    ScriptHost with the server's settings: recycling, the RSS measurement and the probes.
  const children: Tracked[] = [];
  const host = new ScriptHost({
    hostPath: probePath,
    users,
    log: silent,
    fork: trackingFork(children),
    identityOf,
    rssOf,
    recycleAfter,
  });
  const sampler = rssSampler(children);
  const servedBy: number[] = [];
  const probed = new Set<Tracked>();
  /** Waits for the newest host's probe report once, while it is up. */
  const probeNewest = async () => {
    const newest = children.at(-1);
    if (newest === undefined || probed.has(newest)) return;
    probed.add(newest);
    await newest.report;
  };
  const results: Record<'ok' | 'spin' | 'computeOk' | 'computeSpin', ScriptRunResult | null> = {
    ok: null,
    spin: null,
    computeOk: null,
    computeSpin: null,
  };
  let memoryKind: string | null = null;
  let computeMemoryKind: string | null = null;
  try {
    for (let i = 0; i < runs; i++) {
      const compute = i % 2 === 1;
      const r = await host.run({
        script: compute ? COMPUTE_FILL_SCRIPT : FILL_SCRIPT,
        entry: compute ? 'compute' : 'decide',
        facts: FACTS,
        params: {},
      });
      servedBy.push(children.length - 1);
      if (compute) computeMemoryKind = r.ok ? 'ok' : r.kind;
      else memoryKind = r.ok ? 'ok' : r.kind;
      if (r.ok || r.kind !== 'memory' || r.error !== 'the script ran out of memory') {
        failures.push({
          probe: `fill run ${i + 1} (${compute ? 'compute' : 'decide'})`,
          expected: 'memory: the script ran out of memory',
          got: r.ok ? `ok: ${r.output}` : `${r.kind}: ${r.error}`,
        });
        break;
      }
      await probeNewest();
    }
    const run = (script: string, entry: 'decide' | 'compute') =>
      host.run({ script, entry, facts: FACTS, params: {} });
    results.ok = await run(OK_SCRIPT, 'decide');
    await probeNewest();
    results.computeOk = await run(COMPUTE_OK_SCRIPT, 'compute');
    results.spin = await run(SPIN_SCRIPT, 'decide');
    results.computeSpin = await run(COMPUTE_SPIN_SCRIPT, 'compute');
  } finally {
    sampler.stop();
    await host.stop();
  }
  expect('run.ok', 'yes', results.ok?.ok ? results.ok.output : JSON.stringify(results.ok));
  expect(
    'run.timeout',
    'timeout',
    results.spin?.ok === false ? results.spin.kind : 'not a failure',
  );
  const computeValues = results.computeOk?.ok
    ? JSON.stringify(results.computeOk.values)
    : JSON.stringify(results.computeOk);
  expect('run.computeValues', '{"gb":2}', computeValues);
  expect(
    'run.computeTimeout',
    'timeout',
    results.computeSpin?.ok === false ? results.computeSpin.kind : 'not a failure',
  );

  // Recycling: run i is served by host floor(i / recycleAfter).
  const expectedHosts = Math.ceil(runs / recycleAfter);
  servedBy.forEach((index, i) => {
    expect(`recycle.run${i + 1}`, String(Math.floor(i / recycleAfter)), index);
  });
  const pidsServed = new Set(servedBy.map((index) => children[index]?.child.pid));
  expect('recycle.hosts', String(expectedHosts), pidsServed.size);

  // Every host: who the OS says it was, and what its probe answered.
  const hosts: ScriptHostCheckReport['hosts'] = [];
  let probes = 0;
  let heapLimitMb: number | null = null;
  for (const t of children) {
    const pid = t.child.pid ?? null;
    const report = await t.report;
    const uid = t.isolation?.uid ?? null;
    const identity = pid === null ? null : (identities.get(pid) ?? null);
    hosts.push({
      pid,
      uid: uid ?? ownUid,
      identity,
      probes: report ? Object.keys(report).length : 0,
    });
    if (t.isolation !== null) {
      const why = isolationViolation(identity, t.isolation);
      if (why !== null)
        failures.push({ probe: `host ${pid}.identity`, expected: 'isolated', got: why });
      if (uid === ownUid)
        failures.push({ probe: `host ${pid}.uid`, expected: `not ${ownUid}`, got: String(uid) });
    }
    if (!probed.has(t)) continue;
    if (report === null) {
      failures.push({ probe: `host ${pid}.report`, expected: 'a probe report', got: '(none)' });
      continue;
    }
    const table = scriptHostExpectations({ probePath, isolatedUid: uid, ownUid, rosetta });
    for (const [probe, expected] of Object.entries(table)) {
      expect(`host ${pid}.${probe}`, expected, report[probe] ?? '(missing)');
    }
    const heap = Number(report.heapLimitMb);
    heapLimitMb = Number.isFinite(heap) ? heap : null;
    if (heapLimitMb === null || heapLimitMb > MAX_HEAP_LIMIT_MB) {
      failures.push({
        probe: `host ${pid}.heapLimitMb`,
        expected: `<= ${MAX_HEAP_LIMIT_MB}`,
        got: String(report.heapLimitMb),
      });
    }
    probes = Object.keys(table).length;
  }
  const spawnEnvKeys = children[0]?.env ?? [];
  expect('spawnEnvKeys', hostEnvKeys(process.env).join(','), spawnEnvKeys.join(','));

  // The RSS cap leaves room: the peak stays below RSS_MARGIN of it, and the cap is below the
  // container's own limit, so the host is replaced before the kernel's OOM killer acts.
  const containerLimit = await (opts.cgroupMemoryMax ?? cgroupMemoryMax)();
  const sorted = [...afterRun].sort((a, b) => a - b);
  const afterRunMb = {
    min: mb(sorted[0] ?? 0),
    median: mb(sorted[Math.floor(sorted.length / 2)] ?? 0),
    max: mb(sorted.at(-1) ?? 0),
  };
  const peakMb = mb(Math.max(sampler.peak, sorted.at(-1) ?? 0));
  if (peakMb > MAX_RSS_MB * RSS_MARGIN) {
    failures.push({
      probe: 'rss.peakMb',
      expected: `<= ${MAX_RSS_MB * RSS_MARGIN}`,
      got: String(peakMb),
    });
  }
  if (containerLimit !== null && mb(containerLimit) <= MAX_RSS_MB) {
    failures.push({
      probe: 'rss.containerLimitMb',
      expected: `> ${MAX_RSS_MB}`,
      got: String(mb(containerLimit)),
    });
  }

  // 2. The RSS watchdog, with a cap every host is over: replaced after a short run, killed during a
  //    long one (that run fails as out of memory), and the next run gets a new process.
  const watched: Tracked[] = [];
  const watchdogHost = new ScriptHost({
    hostPath: probePath,
    users,
    log: silent,
    fork: trackingFork(watched),
    identityOf,
    maxRssMb: 1,
  });
  let afterRunReplaced = false;
  let midRun: string | null = null;
  try {
    const first = await watchdogHost.run({
      script: OK_SCRIPT,
      entry: 'decide',
      facts: FACTS,
      params: {},
    });
    expect('watchdog.shortRun', 'yes', first.ok ? first.output : JSON.stringify(first));
    afterRunReplaced = watched.length === 1 && (await exitedSoon(watched[0]));
    const slow = await watchdogHost.run({
      script: SLOW_SCRIPT,
      entry: 'decide',
      facts: FACTS,
      params: {},
    });
    midRun = slow.ok ? `ok: ${slow.output}` : `${slow.kind}: ${slow.error}`;
    expect('watchdog.hosts', '2', watched.length);
  } finally {
    await watchdogHost.stop();
  }
  expect('watchdog.afterRunReplaced', 'true', afterRunReplaced);
  if (
    midRun === null ||
    !/^memory: the script sandbox ran out of memory \(rss \d+ MB\)$/.test(midRun)
  ) {
    failures.push({
      probe: 'watchdog.midRun',
      expected: 'memory: … (rss N MB)',
      got: String(midRun),
    });
  }

  const report: ScriptHostCheckReport = {
    ok: failures.length === 0,
    serverUid: ownUid,
    hosts,
    probes,
    spawnEnvKeys,
    heapLimitMb,
    runs: {
      okOutput: results.ok?.ok ? results.ok.output : null,
      timeout: results.spin?.ok === false ? results.spin.kind : null,
      memory: memoryKind,
      computeValues: results.computeOk?.ok ? computeValues : null,
      computeTimeout: results.computeSpin?.ok === false ? results.computeSpin.kind : null,
      computeMemory: computeMemoryKind,
    },
    recycle: { runs: servedBy.length, recycleAfter, hosts: pidsServed.size },
    rss: {
      capMb: MAX_RSS_MB,
      runs: servedBy.length,
      peakMb,
      afterRunMb,
      samples: sampler.samples,
      containerLimitMb: containerLimit === null ? null : mb(containerLimit),
    },
    watchdog: { capMb: 1, afterRunReplaced, midRun },
  };
  if (failures.length > 0) {
    report.error = `${failures.length} script host checks differ`;
    report.failures = failures;
  }
  return report;
}

/** Whether the host has exited within a second (the server kills it after the run). */
async function exitedSoon(t: Tracked | undefined): Promise<boolean> {
  for (let i = 0; i < 20 && t !== undefined && !t.exited; i++) {
    await new Promise((done) => setTimeout(done, 50));
  }
  return t?.exited === true;
}

/** `--check-script-host <probe.js>`; throws a usage message. */
export function parseCheckScriptHostArgs(argv: string[]): string {
  const at = argv.indexOf('--check-script-host');
  const probe = argv[at + 1];
  if (at < 0 || probe === undefined || probe.startsWith('--') || argv.length > at + 2) {
    throw new Error('usage: --check-script-host <script-host-probe.js>');
  }
  return probe;
}

/** The CLI branch of main.ts: prints one JSON line, returns the exit code. */
export async function runCheckScriptHost(
  argv: string[],
  env: NodeJS.ProcessEnv,
  print: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Promise<number> {
  let result: ScriptHostCheckReport | { ok: false; error: string };
  try {
    const probe = resolve(parseCheckScriptHostArgs(argv));
    if (!isAbsolute(probe)) throw new Error('the probe path must be absolute');
    result = await checkScriptHost(probe, {
      isolation: parseIsolation(env, process.platform, process.getuid?.() ?? null),
    });
  } catch (e) {
    result = { ok: false, error: text(e) };
  }
  print(JSON.stringify(result));
  return result.ok ? 0 : 1;
}
