import { describe, expect, it } from 'vitest';
import { scriptHostProbePath } from '../plugins/testing/build.ts';
import {
  checkScriptHost,
  parseCheckScriptHostArgs,
  RSS_MARGIN,
  runCheckScriptHost,
  scriptHostExpectations,
} from './check.ts';
import { scriptHostExecArgv } from './script-host.ts';

describe('checkScriptHost (the real probe host, as the server user)', () => {
  it('finds every probe denied, recycling on schedule and the RSS watchdog working', async () => {
    const probe = scriptHostProbePath();
    const report = await checkScriptHost(probe, {
      isolation: null,
      runs: 6,
      recycleAfter: 3,
      cgroupMemoryMax: async () => null,
    });
    expect(report.failures ?? []).toEqual([]);
    expect(report).toMatchObject({
      ok: true,
      probes: Object.keys(
        scriptHostExpectations({ probePath: probe, isolatedUid: null, ownUid: 0, rosetta: false }),
      ).length,
      spawnEnvKeys: ['NODE_ENV', 'PATH'],
      runs: {
        okOutput: 'yes',
        timeout: 'timeout',
        memory: 'memory',
        computeValues: '{"gb":2}',
        computeTimeout: 'timeout',
        computeMemory: 'memory',
      },
      recycle: { runs: 6, recycleAfter: 3, hosts: 2 },
      watchdog: { capMb: 1, afterRunReplaced: true },
    });
    // Two hosts for the fill runs, then four plain and endless runs: three on a third host, one on
    // a fourth (recycleAfter 3).
    expect(report.hosts).toHaveLength(4);
    expect(report.rss.peakMb).toBeGreaterThan(0);
    expect(report.rss.peakMb).toBeLessThan(report.rss.capMb * RSS_MARGIN);
    expect(report.heapLimitMb).toBeGreaterThanOrEqual(96);
  }, 120_000);

  it('fails when the container leaves no room above the RSS cap', async () => {
    const report = await checkScriptHost(scriptHostProbePath(), {
      isolation: null,
      runs: 1,
      cgroupMemoryMax: async () => 200 * 2 ** 20,
    });
    expect(report.ok).toBe(false);
    expect(report.failures).toContainEqual({
      probe: 'rss.containerLimitMb',
      expected: '> 256',
      got: '200',
    });
  }, 120_000);
});

describe('scriptHostExpectations', () => {
  it('expects the host flags, and EPERM towards the server only for a plugin user', () => {
    const shared = scriptHostExpectations({
      probePath: '/app/server/fixtures/script-host-probe.js',
      isolatedUid: null,
      ownUid: 1000,
      rosetta: false,
    });
    expect(shared).toMatchObject({ signalServer: 'OK', uid: '1000', envKeys: 'NODE_ENV,PATH' });
    expect(shared.execArgv).toBe(
      scriptHostExecArgv('/app/server/fixtures/script-host-probe.js').join(' '),
    );
    const isolated = scriptHostExpectations({
      probePath: '/p.js',
      isolatedUid: 65001,
      ownUid: 1000,
      rosetta: true,
    });
    expect(isolated).toMatchObject({
      signalServer: 'EPERM',
      uid: '65001',
      envKeys: 'NODE_ENV,PATH,UV_USE_IO_URING',
      tcpConnect: 'ERR_ACCESS_DENIED',
    });
  });
});

describe('the command line', () => {
  it('takes exactly one probe path', () => {
    expect(parseCheckScriptHostArgs(['--check-script-host', '/p.js'])).toBe('/p.js');
    expect(() => parseCheckScriptHostArgs(['--check-script-host'])).toThrow(/usage/);
    expect(() => parseCheckScriptHostArgs(['--check-script-host', '/p.js', '--x'])).toThrow(
      /usage/,
    );
  });

  it('prints one JSON line and exits 1 when the host cannot start', async () => {
    const lines: string[] = [];
    const code = await runCheckScriptHost(
      ['--check-script-host', '/nonexistent/probe.js'],
      {},
      (l) => lines.push(l),
    );
    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ ok: false });
  }, 60_000);
});
