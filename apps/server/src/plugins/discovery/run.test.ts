import type { PluginDiscovery } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { RUN_LIMITS, runDiscovery } from './run.ts';
import { ARR_KEY, arrService, arrSpec, fakeNetwork, iface, routeTable } from './testing.ts';

const opts = { product: 'Sonarr', network: false };

describe('runDiscovery: the first step (names, gateway, broadcast)', () => {
  it('finds a Docker name and the Docker host, names first, with the name read without a key', async () => {
    const net = fakeNetwork({
      route: routeTable('172.18.0.1'),
      names: { sonarr: [{ address: '172.18.0.7', family: 4 }] },
      services: {
        '172.18.0.1:8989': arrService('Upstairs'),
        '172.18.0.7:8989': arrService('4K Shows'),
      },
      interfaces: { eth0: [iface('172.18.0.5')] },
      inDocker: true,
    });
    const result = await runDiscovery(arrSpec, opts, net);
    expect(result).toEqual({
      found: [
        {
          url: 'http://sonarr:8989',
          product: 'Sonarr',
          name: '4K Shows',
          version: null,
          via: 'name',
        },
        {
          url: 'http://172.18.0.1:8989',
          product: 'Sonarr',
          name: 'Upstairs',
          version: null,
          via: 'gateway',
        },
      ],
      looked: {
        names: ['sonarr'],
        gateway: '172.18.0.1',
        broadcast: false,
        networks: [],
        ports: [8989],
        bridge: true,
      },
      stoppedEarly: false,
      targets: 2,
    });
    expect(JSON.stringify(result)).not.toContain(ARR_KEY);
  });

  it('never sweeps the local network in the first step', async () => {
    const net = fakeNetwork({ services: { '192.168.1.20:8989': arrService() } });
    const result = await runDiscovery(arrSpec, opts, net);
    expect(result.found).toEqual([]);
    expect(net.calls).toEqual([]);
    expect(result.looked).toMatchObject({ networks: [], bridge: false });
  });

  it('never probes a name that resolves to loopback, metadata, link-local, CGNAT or a public address', async () => {
    const spec: PluginDiscovery = { ...arrSpec, hostnames: ['a', 'b', 'c', 'd', 'e', 'f'] };
    const net = fakeNetwork({
      names: {
        a: [{ address: '127.0.0.1', family: 4 }],
        b: [{ address: '169.254.169.254', family: 4 }],
        c: [{ address: '169.254.7.7', family: 4 }],
        d: [{ address: '100.64.0.9', family: 4 }],
        e: [{ address: '192.0.3.1', family: 4 }],
        f: [{ address: 'fd00::1', family: 6 }],
      },
    });
    await runDiscovery(spec, opts, net);
    expect(net.resolved).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(net.calls).toEqual([]);
  });

  it('a service that is not the product, or answers a probe wrong, is not found', async () => {
    const radarr = { ...arrService(), '/login': { body: '<title>Login - Radarr</title>' } };
    const locked = { ...arrService(), '/ping': { status: 401, body: '' } };
    const net = fakeNetwork({
      route: routeTable('192.168.1.1'),
      names: { sonarr: [{ address: '192.168.1.7', family: 4 }] },
      services: { '192.168.1.1:8989': radarr, '192.168.1.7:8989': locked },
    });
    expect((await runDiscovery(arrSpec, opts, net)).found).toEqual([]);
    // The first miss stops: the read probe and later probes are never fetched.
    expect(net.calls.map((c) => `${c.target.address} ${c.path}`)).toEqual([
      '192.168.1.7 /ping',
      '192.168.1.1 /ping',
      '192.168.1.1 /login',
    ]);
  });

  it('asks Jellyfin servers by broadcast and confirms each answer over HTTP', async () => {
    const spec: PluginDiscovery = {
      setting: 'url',
      ports: [8096],
      probes: [
        {
          path: '/System/Info/Public',
          json: [{ field: 'ProductName', equals: 'Jellyfin Server' }],
        },
      ],
      version: { probe: 0, field: 'Version' },
      name: { probe: 0, field: 'ServerName' },
      broadcast: 'jellyfin',
    };
    const info = (name: string) => ({
      '/System/Info/Public': {
        body: { ProductName: 'Jellyfin Server', Version: '10.10.3', ServerName: name },
      },
    });
    const reply = (address: string) => ({
      from: '192.168.1.20',
      text: JSON.stringify({ Address: address }),
    });
    const net = fakeNetwork({
      replies: [
        reply('http://192.168.1.20:8096'),
        reply('http://192.168.1.21:8920'),
        reply('http://127.0.0.1:8096'),
        reply('http://192.0.3.1:8096'),
      ],
      services: {
        '192.168.1.20:8096': info('Den'),
        '192.168.1.21:8920': { '/System/Info/Public': { body: { ProductName: 'Emby Server' } } },
      },
    });
    const result = await runDiscovery(spec, { product: 'Jellyfin', network: false }, net);
    expect(net.broadcasts).toEqual([['255.255.255.255', '192.168.1.255']]);
    expect(result.found).toEqual([
      {
        url: 'http://192.168.1.20:8096',
        product: 'Jellyfin',
        name: 'Den',
        version: '10.10.3',
        via: 'broadcast',
      },
    ]);
    expect(net.calls.map((c) => c.target.address)).toEqual(['192.168.1.20', '192.168.1.21']);
  });
});

describe('runDiscovery: searching the local network too', () => {
  it('sweeps the /24 of each interface on every port, without the server itself, and drops repeats', async () => {
    const spec: PluginDiscovery = { ...arrSpec, ports: [8989, 9898] };
    const net = fakeNetwork({
      route: routeTable('192.168.1.1'),
      names: { sonarr: [{ address: '192.168.1.30', family: 4 }] },
      services: { '192.168.1.30:8989': arrService(), '192.168.1.44:9898': arrService('Other') },
      interfaces: {
        eth0: [iface('192.168.1.10')],
        eth1: [iface('10.0.5.2')],
        wan: [iface('192.0.3.9')],
      },
    });
    const result = await runDiscovery(spec, { ...opts, network: true }, net);
    expect(result.found.map((f) => [f.url, f.via])).toEqual([
      ['http://sonarr:8989', 'name'],
      ['http://192.168.1.44:9898', 'network'],
    ]);
    expect(result.looked.networks).toEqual(['192.168.1.0/24', '10.0.5.0/24']);
    // 2 /24s × 253 addresses × 2 ports; the name's and the gateway's addresses only once.
    expect(result.targets).toBe(2 * 253 * 2);
    const firsts = net.calls
      .filter((c) => c.path === '/ping')
      .map((c) => `${c.target.address}:${c.target.port}`);
    expect(new Set(firsts).size).toBe(firsts.length);
    expect(firsts).not.toContain('192.168.1.10:8989');
    expect(firsts.every((a) => a.startsWith('192.168.1.') || a.startsWith('10.0.5.'))).toBe(true);
  });

  it(`probes at most ${RUN_LIMITS.concurrency} targets at once`, async () => {
    const net = fakeNetwork({ delayMs: 5 });
    await runDiscovery(arrSpec, { ...opts, network: true }, net);
    expect(net.maxInFlight).toBe(RUN_LIMITS.concurrency);
  });

  it('stops at the time box and answers what it found so far', async () => {
    // An empty address takes longer than the time box, so only the first batch ever starts.
    const net = fakeNetwork({
      delayMs: 400,
      serviceDelayMs: 5,
      names: { sonarr: [{ address: '192.168.1.30', family: 4 }] },
      services: { '192.168.1.30:8989': arrService() },
    });
    const started = Date.now();
    const result = await runDiscovery(arrSpec, { ...opts, network: true, timeBoxMs: 150 }, net);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result.stoppedEarly).toBe(true);
    expect(result.found.map((f) => f.url)).toEqual(['http://sonarr:8989']);
    expect(net.calls.length).toBeLessThan(253);
  });

  it('stops when the caller cancels', async () => {
    const stop = new AbortController();
    const net = fakeNetwork({ delayMs: 400 });
    const pending = runDiscovery(arrSpec, { ...opts, network: true, signal: stop.signal }, net);
    setTimeout(() => stop.abort(), 50);
    const result = await pending;
    expect(result.stoppedEarly).toBe(false);
    expect(net.calls.length).toBeLessThan(253);
  });
});
