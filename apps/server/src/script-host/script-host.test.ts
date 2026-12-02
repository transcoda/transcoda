import type { ScriptFacts } from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginIsolation } from '../platform/config.ts';
import type { ProcessIdentity } from '../plugins/runtime/isolation.ts';
import { type ChildLike, type ForkOptions, forkHost } from '../plugins/runtime/process.ts';
import { scriptHostPath } from '../plugins/testing/build.ts';
import { fakeFork } from '../plugins/testing/fake-child.ts';
import { SCRIPT_PROTOCOL_VERSION } from './protocol.ts';
import { RUN_LIMITS, ScriptHost, scriptHostExecArgv } from './script-host.ts';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

const FACTS = {
  version: 1,
  file: { path: '/media/a.mkv', name: 'a.mkv', extension: 'mkv', folder: '/media', sizeBytes: 5e9 },
  streams: [],
  steps: [],
} as unknown as ScriptFacts;

const BIG = `// @output big Big
// @output small Small
function decide(facts) { console.log('size', facts.file.sizeBytes); return facts.file.sizeBytes > 1e9 ? 'big' : 'small'; }
`;

let host: ScriptHost | null = null;
afterEach(async () => {
  await host?.stop();
  host = null;
});

/** forkHost, remembering each child it started. */
function trackedFork() {
  const children: ChildLike[] = [];
  return {
    children,
    fork(opts: ForkOptions): ChildLike {
      const c = forkHost(opts);
      children.push(c);
      return c;
    },
  };
}

describe('script host (a real process)', () => {
  it('runs a script in its own process and answers with the output and the log', async () => {
    host = new ScriptHost({ hostPath: scriptHostPath(), users: null, log });
    const r = await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} });
    expect(r).toMatchObject({ ok: true, output: 'big', log: ['size 5000000000'] });
  });

  it('runs compute in the process and answers with its values', async () => {
    host = new ScriptHost({ hostPath: scriptHostPath(), users: null, log });
    const script =
      '// @value gb number\nfunction compute(f) { return { gb: f.file.sizeBytes / 1e9 }; }';
    const r = await host.run({ script, entry: 'compute', facts: FACTS, params: {} });
    expect(r).toMatchObject({ ok: true, output: null, values: { gb: 5 } });
  });

  it('sees nothing of the server: no process, no require, no fetch', async () => {
    host = new ScriptHost({ hostPath: scriptHostPath(), users: null, log });
    const probe = `// @output a A
function decide() {
  return [typeof process, typeof require, typeof fetch, typeof globalThis.WebAssembly].join(',');
}`;
    const r = await host.run({ script: probe, entry: 'decide', facts: FACTS, params: {} });
    expect(r).toMatchObject({ ok: true, output: 'undefined,undefined,undefined,undefined' });
  });

  it('a script that never ends times out, and the next one runs', async () => {
    host = new ScriptHost({
      hostPath: scriptHostPath(),
      users: null,
      log,
      limits: { ...RUN_LIMITS, cpuMs: 200 },
    });
    const loop = await host.run({
      script: '// @output a A\nfunction decide() { for (;;) {} }',
      entry: 'decide',
      facts: FACTS,
      params: {},
    });
    expect(loop).toMatchObject({ ok: false, kind: 'timeout' });
    expect(
      await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
    ).toMatchObject({ ok: true });
  });

  it('replaces the process after recycleAfter runs, and after it died', async () => {
    const tracked = trackedFork();
    host = new ScriptHost({
      hostPath: scriptHostPath(),
      users: null,
      log,
      recycleAfter: 2,
      fork: tracked.fork,
    });
    for (let i = 0; i < 3; i += 1) {
      expect(
        await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
      ).toMatchObject({ ok: true });
    }
    expect(tracked.children).toHaveLength(2);
    tracked.children[1]?.kill('SIGKILL');
    await new Promise((done) => setTimeout(done, 100));
    expect(
      await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
    ).toMatchObject({ ok: true });
    expect(tracked.children).toHaveLength(3);
  });

  it('replaces the process when its resident memory passes the cap, after a run or during one', async () => {
    const tracked = trackedFork();
    let rss = 10 * 1024 * 1024;
    host = new ScriptHost({
      hostPath: scriptHostPath(),
      users: null,
      log,
      fork: tracked.fork,
      maxRssMb: 100,
      rssOf: async () => rss,
    });
    expect(
      await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
    ).toMatchObject({ ok: true });
    expect(
      await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
    ).toMatchObject({ ok: true });
    expect(tracked.children).toHaveLength(1);
    rss = 200 * 1024 * 1024;
    expect(
      await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
    ).toMatchObject({ ok: true });
    expect(
      await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
    ).toMatchObject({ ok: true });
    // Over the cap after each of those two runs: each was the last of its process.
    expect(tracked.children).toHaveLength(2);
    // A run that is still going when the cap is passed is stopped.
    const loop = await host.run({
      script: '// @output a A\nfunction decide() { for (;;) {} }',
      entry: 'decide',
      facts: FACTS,
      params: {},
    });
    expect(loop).toMatchObject({ ok: false, kind: 'memory' });
    expect(loop.ok === false && loop.error).toMatch(/ran out of memory \(rss 210 MB\)/);
  });

  it('a stopped host runs nothing', async () => {
    host = new ScriptHost({ hostPath: scriptHostPath(), users: null, log });
    await host.stop();
    expect(
      await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} }),
    ).toMatchObject({
      ok: false,
      error: 'the server is shutting down',
    });
  });
});

describe('script host isolation', () => {
  const ISO: PluginIsolation = {
    uid: 2000,
    gid: 2000,
    runDir: '/run/transcoda/plugins',
    setprivPath: '/usr/bin/setpriv',
  };
  const ready = (fork: ReturnType<typeof fakeFork>) => (opts: ForkOptions) => {
    const child = fork.fork(opts);
    child.autoReady = false;
    queueMicrotask(() =>
      child.emit('message', { v: SCRIPT_PROTOCOL_VERSION, id: 'host', type: 'ready' }),
    );
    return child;
  };
  const isolated: ProcessIdentity = {
    uid: 2000,
    gid: 2000,
    capEff: '0',
    capPrm: '0',
    capAmb: '0',
    noNewPrivs: 1,
    nice: 10,
    oomScoreAdj: 1000,
  } as ProcessIdentity;

  it('runs as a plugin user from the shared pool, read-only on its own file', async () => {
    const fork = fakeFork();
    const users = { take: vi.fn(() => ISO), release: vi.fn(async () => {}) };
    host = new ScriptHost({
      hostPath: '/app/server/script-host.js',
      users,
      log,
      fork: ready(fork),
      identityOf: async () => isolated,
    });
    const pending = host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} });
    await vi.waitFor(() => expect(fork.children[0]?.sent).toHaveLength(1));
    const child = fork.children[0];
    expect(child?.opts).toMatchObject({ isolation: ISO, bundlePath: null });
    expect(child?.opts.execArgv).toEqual(scriptHostExecArgv('/app/server/script-host.js'));
    expect(child?.opts.execArgv).toContain('--allow-fs-read=/app/server/script-host.js');
    expect(Object.keys(child?.opts.env ?? {}).every((k) => k === 'PATH' || k === 'NODE_ENV')).toBe(
      true,
    );
    const sent = child?.sent[0] as unknown as { id: string };
    child?.emit('message', {
      v: SCRIPT_PROTOCOL_VERSION,
      id: sent.id,
      type: 'result',
      result: { ok: true, output: 'big', reason: null, values: null, log: [], ms: 1 },
    });
    expect(await pending).toMatchObject({ ok: true, output: 'big' });
    await host.stop();
    expect(users.release).toHaveBeenCalledWith(2000);
  });

  it('refuses to run in a host that is not isolated', async () => {
    const fork = fakeFork();
    host = new ScriptHost({
      hostPath: '/app/server/script-host.js',
      users: { take: () => ISO, release: async () => {} },
      log,
      fork: ready(fork),
      identityOf: async () => ({ ...isolated, uid: 0 }),
    });
    const r = await host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} });
    expect(r).toMatchObject({ ok: false, kind: 'error' });
    expect(r.ok ? '' : r.error).toContain('not isolated: uid expected 2000, got 0');
    expect(fork.children[0]?.signals).toContain('SIGKILL');
  });

  it('a host that answers garbage is replaced; a path with a comma is refused', async () => {
    const fork = fakeFork();
    host = new ScriptHost({ hostPath: '/x/script-host.js', users: null, log, fork: ready(fork) });
    const pending = host.run({ script: BIG, entry: 'decide', facts: FACTS, params: {} });
    await vi.waitFor(() => expect(fork.children[0]?.sent).toHaveLength(1));
    fork.children[0]?.emit('message', { nonsense: true });
    expect(await pending).toMatchObject({ ok: false, error: 'the script sandbox misbehaved' });
    expect(() => scriptHostExecArgv('/a,b/script-host.js')).toThrow(/may not contain/);
  });
});
