import { describe, expect, it } from 'vitest';
import {
  discoverable,
  hostsOf,
  localNetworks,
  parseGateway,
  RESOLVE_MS,
  resolveNames,
} from './targets.ts';
import { iface, routeTable } from './testing.ts';

describe('discoverable', () => {
  it.each(['10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.1.20'])('takes %s', (ip) => {
    expect(discoverable(ip)).toBe(true);
  });

  it.each([
    ['loopback', '127.0.0.1'],
    ['this network', '0.0.0.0'],
    ['link-local', '169.254.10.1'],
    ['cloud metadata', '169.254.169.254'],
    ['Alibaba metadata', '100.100.100.200'],
    ['CGNAT and Tailscale', '100.64.0.1'],
    ['a public address', '198.17.0.1'],
    ['172.32/16, outside RFC 1918', '172.32.0.1'],
    ['benchmarking', '198.18.0.1'],
    ['documentation', '192.0.2.1'],
    ['multicast', '224.0.0.1'],
    ['broadcast', '255.255.255.255'],
    ['IPv6 ULA', 'fd00::1'],
    ['IPv6 loopback', '::1'],
    ['IPv4-mapped IPv6', '::ffff:192.168.1.20'],
    ['a name', 'sonarr'],
  ])('refuses %s (%s)', (_label, ip) => {
    expect(discoverable(ip)).toBe(false);
  });
});

describe('localNetworks', () => {
  it('takes the /24 of each up, private IPv4 interface, at most two, even from a /16', () => {
    const nets = localNetworks({
      lo: [iface('127.0.0.1', { internal: true })],
      eth0: [
        iface('172.18.0.5', { netmask: '255.255.0.0', cidr: '172.18.0.5/16' }),
        iface('fd00::5', { family: 'IPv6' }),
      ],
      tailscale0: [iface('100.101.102.103')],
      wan: [iface('203.0.114.7')],
      eth1: [iface('192.168.1.10'), iface('192.168.1.11')],
      eth2: [iface('10.1.2.3')],
    });
    expect(nets).toEqual([
      {
        network: '172.18.0.0/24',
        self: '172.18.0.5',
        own: ['172.18.0.5'],
        broadcast: '172.18.0.255',
      },
      {
        network: '192.168.1.0/24',
        self: '192.168.1.10',
        own: ['192.168.1.10', '192.168.1.11'],
        broadcast: '192.168.1.255',
      },
    ]);
  });

  it('a /24 has 253 addresses to probe: 254 hosts without the server itself', () => {
    const [net] = localNetworks({ eth0: [iface('192.168.1.10')] });
    if (!net) throw new Error('no network');
    const hosts = hostsOf(net);
    expect(hosts).toHaveLength(253);
    expect(hosts).not.toContain('192.168.1.10');
    expect(hosts).not.toContain('192.168.1.0');
    expect(hosts).not.toContain('192.168.1.255');
    expect(hosts.every((h) => discoverable(h))).toBe(true);
  });

  it("never probes any of the server's own addresses in a /24", () => {
    const [net] = localNetworks({ eth0: [iface('192.168.1.10'), iface('192.168.1.11')] });
    if (!net) throw new Error('no network');
    const hosts = hostsOf(net);
    expect(hosts).toHaveLength(252);
    expect(hosts).not.toContain('192.168.1.10');
    expect(hosts).not.toContain('192.168.1.11');
  });
});

describe('parseGateway', () => {
  it('reads the default route of /proc/net/route', () => {
    expect(parseGateway(routeTable('172.18.0.1'))).toBe('172.18.0.1');
  });

  it.each([
    ['a public gateway', routeTable('203.0.114.1')],
    ['a CGNAT gateway', routeTable('100.64.0.1')],
    [
      'no default route',
      'Iface\tDestination\tGateway\nX\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF',
    ],
    ['no table', null],
    ['junk', 'nonsense'],
  ])('answers null for %s', (_label, table) => {
    expect(parseGateway(table)).toBeNull();
  });
});

describe('resolveNames', () => {
  const answers: Record<string, { address: string; family: number }[]> = {
    sonarr: [{ address: '172.18.0.7', family: 4 }],
    loop: [{ address: '127.0.0.1', family: 4 }],
    meta: [{ address: '169.254.169.254', family: 4 }],
    link: [{ address: '169.254.3.3', family: 4 }],
    public: [{ address: '192.0.3.1', family: 4 }],
    cgnat: [{ address: '100.64.1.1', family: 4 }],
    v6: [{ address: 'fd00::7', family: 6 }],
    mixed: [
      { address: '127.0.0.1', family: 4 },
      { address: '10.0.0.9', family: 4 },
    ],
  };
  const resolve = async (name: string) => {
    const a = answers[name];
    if (!a) throw new Error('ENOTFOUND');
    return a;
  };

  it('keeps a name only with a discoverable IPv4 answer, the one probed', async () => {
    expect(await resolveNames(Object.keys(answers).concat('missing'), resolve)).toEqual([
      { name: 'sonarr', address: '172.18.0.7' },
      { name: 'mixed', address: '10.0.0.9' },
    ]);
  });

  it(`gives up on a name that takes longer than ${RESOLVE_MS} ms`, async () => {
    const slow = () => new Promise<never>(() => {});
    const started = Date.now();
    expect(await resolveNames(['sonarr'], slow)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(RESOLVE_MS + 1_000);
  });
});
