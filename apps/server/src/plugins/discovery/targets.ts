import { isIPv4 } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { type AddressKind, classifyAddress } from '../network/address-policy.ts';

// Where discovery may look: the server's own private IPv4 networks, the default gateway and
// Docker service names, each answer checked before anything connects to it
// (docs/dev/plugins-host.md, "Discovery").

export type Classify = (ip: string) => AddressKind;

/** Most interfaces whose /24 is swept. */
export const MAX_NETWORKS = 2;

const v4 = (ip: string): number => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
const inV4 = (ip: string, base: string, bits: number): boolean => {
  const size = 2 ** (32 - bits);
  return Math.floor(v4(ip) / size) === Math.floor(v4(base) / size);
};

/**
 * Whether discovery may connect to an address: an IPv4 address that the fetch proxy's policy
 * calls private and that lies in RFC 1918 (10/8, 172.16/12, 192.168/16). Loopback, link-local,
 * metadata, reserved and public addresses, CGNAT and Tailscale (100.64/10) and all of IPv6 are
 * never probed.
 */
export function discoverable(ip: string, classify: Classify = classifyAddress): boolean {
  if (!isIPv4(ip) || classify(ip) !== 'private') return false;
  return inV4(ip, '10.0.0.0', 8) || inV4(ip, '172.16.0.0', 12) || inV4(ip, '192.168.0.0', 16);
}

export interface LocalNetwork {
  /** `192.168.1.0/24` */
  network: string;
  /** The server's (first) own address there. */
  self: string;
  /** Every address the server has in this /24: none of them is probed. */
  own: string[];
  /** The /24's directed broadcast address. */
  broadcast: string;
}

/**
 * The /24 around each up, private IPv4 interface (at most `MAX_NETWORKS`), even when its netmask
 * is wider, as a Docker bridge's /16 is: a sweep stays at 254 addresses per interface.
 */
export function localNetworks(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  classify: Classify = classifyAddress,
): LocalNetwork[] {
  const out: LocalNetwork[] = [];
  for (const infos of Object.values(interfaces)) {
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal || !discoverable(info.address, classify))
        continue;
      const prefix = info.address.split('.').slice(0, 3).join('.');
      const known = out.find((n) => n.network === `${prefix}.0/24`);
      if (known) {
        known.own.push(info.address);
        continue;
      }
      if (out.length === MAX_NETWORKS) continue;
      out.push({
        network: `${prefix}.0/24`,
        self: info.address,
        own: [info.address],
        broadcast: `${prefix}.255`,
      });
    }
  }
  return out;
}

/** The 254 host addresses of a /24, without the server's own. */
export function hostsOf(net: LocalNetwork): string[] {
  const prefix = net.network.slice(0, -'.0/24'.length);
  const out: string[] = [];
  for (let i = 1; i <= 254; i++) {
    const ip = `${prefix}.${i}`;
    if (!net.own.includes(ip)) out.push(ip);
  }
  return out;
}

/**
 * The default gateway from `/proc/net/route` (columns Iface, Destination, Gateway, Flags, …; hex,
 * little-endian), when it is discoverable. In a Docker bridge network it is the Docker host.
 */
export function parseGateway(
  routeTable: string | null,
  classify: Classify = classifyAddress,
): string | null {
  if (!routeTable) return null;
  for (const line of routeTable.split('\n').slice(1)) {
    const [, destination, gateway, flags, , , , mask] = line.trim().split(/\s+/);
    if (destination !== '00000000' || mask !== '00000000') continue;
    if (!gateway || !/^[0-9A-Fa-f]{8}$/.test(gateway)) continue;
    // RTF_UP (1) and RTF_GATEWAY (2).
    if ((Number.parseInt(flags ?? '0', 16) & 3) !== 3) continue;
    const ip = [6, 4, 2, 0].map((i) => Number.parseInt(gateway.slice(i, i + 2), 16)).join('.');
    if (discoverable(ip, classify)) return ip;
  }
  return null;
}

export type Resolve = (hostname: string) => Promise<{ address: string; family: number }[]>;

/** How long one name may take to resolve. */
export const RESOLVE_MS = 2_000;

/**
 * Each Docker service name resolved once (Docker's embedded DNS answers them on a user-defined
 * network). A name is kept only with its first discoverable IPv4 answer, the address that is
 * then probed, so a name that resolves to loopback or a public address is never reached.
 */
export async function resolveNames(
  hostnames: readonly string[],
  resolve: Resolve,
  classify: Classify = classifyAddress,
): Promise<{ name: string; address: string }[]> {
  const answers = await Promise.all(
    hostnames.map(async (name) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const all = await Promise.race([
          resolve(name),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), RESOLVE_MS);
          }),
        ]);
        const hit = all.find((a) => a.family === 4 && discoverable(a.address, classify));
        return hit ? { name, address: hit.address } : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return answers.filter((a): a is { name: string; address: string } => a !== null);
}
