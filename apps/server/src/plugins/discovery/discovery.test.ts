import type { PluginDetail } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import type { LogFields } from '../../platform/logger.ts';
import { PluginServiceError } from '../errors.ts';
import { DISCOVERY_LIMITS, DiscoveryRateLimited, PluginDiscoveryService } from './discovery.ts';
import { arrService, arrSpec, fakeNetwork } from './testing.ts';

function service(over: { detail?: Partial<PluginDetail> | null; delayMs?: number } = {}) {
  let now = 1_000_000;
  const logs: LogFields[] = [];
  const debug: LogFields[] = [];
  const net = fakeNetwork({
    names: { sonarr: [{ address: '172.18.0.7', family: 4 }] },
    services: { '172.18.0.7:8989': arrService() },
    ...(over.delayMs ? { delayMs: over.delayMs } : {}),
  });
  const detail =
    over.detail === null
      ? null
      : ({
          name: 'sonarr',
          manifest: { discovery: arrSpec },
          integration: { id: 'sonarr', title: 'Sonarr' },
          ...over.detail,
        } as unknown as PluginDetail);
  const svc = new PluginDiscoveryService({
    plugin: (name) => (name === 'sonarr' ? detail : null),
    log: {
      info: (e) => logs.push(e),
      warn: () => {},
      error: () => {},
      debug: (e) => debug.push(e),
    },
    now: () => now,
    run: net,
  });
  return {
    svc,
    net,
    logs,
    debug,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

describe('PluginDiscoveryService', () => {
  it('searches with the stored manifest and logs one line with counts, never the addresses', async () => {
    const { svc, logs, debug } = service();
    const result = await svc.discover('sonarr', false, 'u1');
    expect(result.found.map((f) => f.url)).toEqual(['http://sonarr:8989']);
    expect(logs).toEqual([
      {
        msg: 'plugin discovery',
        plugin: 'sonarr',
        user: 'u1',
        network: false,
        targets: 1,
        found: 1,
        ms: 0,
        stoppedEarly: false,
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain('sonarr:8989');
    expect(debug).toEqual([
      { msg: 'plugin discovery found', plugin: 'sonarr', urls: ['http://sonarr:8989'] },
    ]);
  });

  it('is not found for an unknown plugin, one without a description and one without an integration', async () => {
    await expect(service().svc.discover('other', false, 'u1')).rejects.toBeInstanceOf(
      PluginServiceError,
    );
    const bare = service({ detail: { manifest: {} as PluginDetail['manifest'] } });
    await expect(bare.svc.discover('sonarr', false, 'u1')).rejects.toMatchObject({
      code: 'not-found',
    });
    const noIntegration = service({ detail: { integration: null } });
    await expect(noIntegration.svc.discover('sonarr', false, 'u1')).rejects.toMatchObject({
      code: 'not-found',
    });
    expect(bare.net.calls).toEqual([]);
  });

  it(`reuses a plugin's answer for ${DISCOVERY_LIMITS.cacheMs / 1000} s, per step`, async () => {
    const { svc, net, tick } = service();
    const first = await svc.discover('sonarr', false, 'u1');
    tick(DISCOVERY_LIMITS.cacheMs - 1);
    expect(await svc.discover('sonarr', false, 'u2')).toBe(first);
    expect(net.calls).toHaveLength(3);
    await svc.discover('sonarr', true, 'u1');
    tick(1);
    expect(await svc.discover('sonarr', false, 'u1')).not.toBe(first);
  });

  it('runs one search at a time, server-wide', async () => {
    const { svc } = service({ delayMs: 30 });
    const first = svc.discover('sonarr', false, 'u1');
    await expect(svc.discover('sonarr', true, 'u2')).rejects.toBeInstanceOf(DiscoveryRateLimited);
    await first;
    await expect(svc.discover('sonarr', true, 'u2')).resolves.toBeDefined();
  });

  it(`allows ${DISCOVERY_LIMITS.perUser} searches per user in 10 minutes`, async () => {
    const { svc, tick } = service();
    for (let i = 0; i < DISCOVERY_LIMITS.perUser; i++) {
      await svc.discover('sonarr', i % 2 === 0, 'u1');
      tick(DISCOVERY_LIMITS.cacheMs);
    }
    const refused = await svc.discover('sonarr', false, 'u1').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(DiscoveryRateLimited);
    expect((refused as DiscoveryRateLimited).retryAfterSeconds).toBe(
      (DISCOVERY_LIMITS.windowMs - DISCOVERY_LIMITS.perUser * DISCOVERY_LIMITS.cacheMs) / 1000,
    );
    await expect(svc.discover('sonarr', false, 'u2')).resolves.toBeDefined();
    tick(DISCOVERY_LIMITS.windowMs);
    await expect(svc.discover('sonarr', true, 'u1')).resolves.toBeDefined();
  });

  it('does not keep the answer of a canceled search', async () => {
    const { svc, net } = service({ delayMs: 20 });
    const stop = new AbortController();
    const pending = svc.discover('sonarr', false, 'u1', stop.signal);
    stop.abort();
    await pending;
    const before = net.calls.length;
    await svc.discover('sonarr', false, 'u1');
    expect(net.calls.length).toBeGreaterThan(before);
  });
});
