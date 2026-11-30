// Test support for discovery: a network made of plain data, so no test ever probes a real one.
import type { NetworkInterfaceInfo } from 'node:os';
import type { DiscoveryAnswer, PluginDiscovery } from '@transcoda/shared';
import type { UdpReply } from './jellyfin-udp.ts';
import type { ProbeTarget } from './probe.ts';
import type { DiscoveryDeps } from './run.ts';

export const iface = (address: string, over: Partial<NetworkInterfaceInfo> = {}) =>
  ({
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal: false,
    cidr: `${address}/24`,
    ...over,
  }) as NetworkInterfaceInfo;

/** A `/proc/net/route` whose default route goes through `gateway` (hex, little-endian). */
export function routeTable(gateway: string): string {
  const hex = gateway
    .split('.')
    .reverse()
    .map((n) => Number(n).toString(16).padStart(2, '0').toUpperCase())
    .join('');
  return [
    'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
    `eth0\t00000000\t${hex}\t0003\t0\t0\t0\t00000000\t0\t0\t0`,
    'eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
  ].join('\n');
}

export const arrSpec: PluginDiscovery = {
  setting: 'url',
  hostnames: ['sonarr'],
  ports: [8989],
  probes: [
    { path: '/ping', json: [{ field: 'status', equals: 'OK' }] },
    { path: '/login', bodyIncludes: '<title>Login - Sonarr</title>' },
    { path: '/Content/manifest.json', read: true },
  ],
  name: { probe: 2, field: 'name' },
};

export const ARR_KEY = 'f0e1d2c3b4a5968778695a4b3c2d1e0f';

/** What a Sonarr answers without a key, with its key in a page discovery must never show. */
export const arrService = (
  name = 'Sonarr',
): Record<string, { status?: number; body: unknown }> => ({
  '/ping': { body: { status: 'OK' } },
  '/login': { body: '<html><head><title>Login - Sonarr</title></head></html>' },
  '/Content/manifest.json': { body: { name, apiKey: ARR_KEY } },
  '/initialize.json': { body: { apiKey: ARR_KEY } },
});

export interface FakeNetwork extends DiscoveryDeps {
  /** Every request made, in order. */
  calls: { target: ProbeTarget; path: string }[];
  resolved: string[];
  broadcasts: string[][];
  maxInFlight: number;
}

export function fakeNetwork(
  opts: {
    interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>;
    route?: string | null;
    names?: Record<string, { address: string; family: number }[]>;
    /** Keyed `<address>:<port>`, then by path. */
    services?: Record<string, Record<string, { status?: number; body: unknown }>>;
    replies?: UdpReply[];
    /** How long each answer takes. */
    delayMs?: number;
    /** How long an address with a service takes to answer, when not `delayMs`. */
    serviceDelayMs?: number;
    inDocker?: boolean;
  } = {},
): FakeNetwork {
  let inFlight = 0;
  const net: FakeNetwork = {
    calls: [],
    resolved: [],
    broadcasts: [],
    maxInFlight: 0,
    interfaces: () => opts.interfaces ?? { eth0: [iface('192.168.1.10')] },
    routeTable: async () => (opts.route === undefined ? null : opts.route),
    resolve: async (name) => {
      net.resolved.push(name);
      const hit = opts.names?.[name];
      if (!hit) throw new Error('ENOTFOUND');
      return hit;
    },
    get: async (target, path, signal) => {
      net.calls.push({ target, path });
      inFlight++;
      net.maxInFlight = Math.max(net.maxInFlight, inFlight);
      try {
        const delay =
          opts.services?.[`${target.address}:${target.port}`] !== undefined
            ? (opts.serviceDelayMs ?? opts.delayMs)
            : opts.delayMs;
        if (delay) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, delay);
            signal.addEventListener('abort', () => {
              clearTimeout(t);
              resolve();
            });
          });
          if (signal.aborted) return null;
        }
        const answer = opts.services?.[`${target.address}:${target.port}`]?.[path];
        if (!answer) return null;
        const body = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
        return { status: answer.status ?? 200, body } satisfies DiscoveryAnswer;
      } finally {
        inFlight--;
      }
    },
    broadcast: async (targets) => {
      net.broadcasts.push([...targets]);
      return opts.replies ?? [];
    },
    inDocker: () => opts.inDocker ?? false,
  };
  return net;
}
