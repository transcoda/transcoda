import type { NetworkInterfaceInfo } from 'node:os';
import {
  type DiscoveryAnswer,
  discoveryMatch,
  discoveryProbeMatches,
  type PluginDiscovery,
} from '@transcoda/shared';
import { addressVerdict, classifyAddress, isPrivateHost } from '../network/address-policy.ts';
import { type Broadcast, parseJellyfinReply } from './jellyfin-udp.ts';
import type { ProbeGet, ProbeTarget } from './probe.ts';
import {
  type Classify,
  discoverable,
  hostsOf,
  localNetworks,
  parseGateway,
  type Resolve,
  resolveNames,
} from './targets.ts';

// One discovery run for one plugin: collect the targets, probe them 32 at a time inside a
// 10-second box, and keep only what matched.

/** Fixed, not settings: discovery is bounded by core, never by a plugin or a row. */
export const RUN_LIMITS = { timeBoxMs: 10_000, concurrency: 32 } as const;

export const VIAS = ['name', 'gateway', 'broadcast', 'network'] as const;
export type Via = (typeof VIAS)[number];

export interface DiscoveryDeps {
  interfaces(): NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** `/proc/net/route`, or null where there is none. */
  routeTable(): Promise<string | null>;
  resolve: Resolve;
  /** Address classification (tests stand loopback in for a LAN); default the fetch proxy's. */
  classify?: Classify | undefined;
  get: ProbeGet;
  broadcast: Broadcast;
  /** Whether the server runs in a container (`/.dockerenv`). */
  inDocker(): boolean;
}

export interface Found {
  url: string;
  product: string;
  name: string | null;
  version: string | null;
  via: Via;
}

export interface DiscoverResult {
  found: Found[];
  looked: {
    names: string[];
    gateway: string | null;
    broadcast: boolean;
    /** The /24s swept; empty unless the run searched the local network. */
    networks: string[];
    ports: number[];
    /** Likely in a Docker bridge network, which cannot see the home network. */
    bridge: boolean;
  };
  stoppedEarly: boolean;
  /** Addresses and ports probed. */
  targets: number;
}

interface Candidate extends ProbeTarget {
  via: Via;
}

async function check(
  spec: PluginDiscovery,
  target: ProbeTarget,
  get: ProbeGet,
  signal: AbortSignal,
): Promise<ReturnType<typeof discoveryMatch>> {
  const answers: (DiscoveryAnswer | null)[] = spec.probes.map(() => null);
  for (const [i, probe] of spec.probes.entries()) {
    if (probe.read === true) continue;
    const answer = await get(target, probe.path, signal);
    if (!answer || !discoveryProbeMatches(probe, answer)) {
      return { match: false, version: null, name: null };
    }
    answers[i] = answer;
  }
  // Read probes only once the service is known to be the right one.
  for (const [i, probe] of spec.probes.entries()) {
    if (probe.read === true) answers[i] = await get(target, probe.path, signal);
  }
  return discoveryMatch(spec, answers);
}

/**
 * What a run may suggest: a private IP literal or a single-label name whose checked address the
 * fetch proxy would also let a private origin reach. A last check, after the targets' own.
 */
export function suggestible(c: Pick<ProbeTarget, 'address' | 'host'>, classify: Classify): boolean {
  return (
    discoverable(c.address, classify) &&
    isPrivateHost(c.host, classify) &&
    addressVerdict(classify(c.address), true) === null
  );
}

export async function runDiscovery(
  spec: PluginDiscovery,
  opts: { product: string; network: boolean; signal?: AbortSignal | undefined; timeBoxMs?: number },
  deps: DiscoveryDeps,
): Promise<DiscoverResult> {
  const classify = deps.classify ?? classifyAddress;
  const box = new AbortController();
  let stoppedEarly = false;
  const timer = setTimeout(() => {
    stoppedEarly = true;
    box.abort();
  }, opts.timeBoxMs ?? RUN_LIMITS.timeBoxMs);
  const onAbort = () => box.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  if (opts.signal?.aborted) box.abort();
  const signal = box.signal;
  const scheme = spec.scheme ?? 'http';
  try {
    const nets = localNetworks(deps.interfaces(), classify);
    const [names, gateway, replies] = await Promise.all([
      resolveNames(spec.hostnames ?? [], deps.resolve, classify),
      deps.routeTable().then(
        (t) => parseGateway(t, classify),
        () => null,
      ),
      spec.broadcast === 'jellyfin'
        ? deps
            .broadcast(['255.255.255.255', ...nets.map((n) => n.broadcast)], signal)
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    const candidates: Candidate[] = [];
    const seen = new Set<string>();
    const add = (c: Candidate) => {
      const key = `${c.address}:${c.port}`;
      if (seen.has(key) || !suggestible(c, classify)) return;
      seen.add(key);
      candidates.push(c);
    };
    for (const { name, address } of names) {
      for (const port of spec.ports) add({ address, port, host: name, scheme, via: 'name' });
    }
    if (gateway) {
      for (const port of spec.ports)
        add({ address: gateway, port, host: gateway, scheme, via: 'gateway' });
    }
    for (const reply of replies) {
      const at = parseJellyfinReply(reply, classify);
      if (at) add({ ...at, host: at.address, via: 'broadcast' });
    }
    if (opts.network) {
      for (const net of nets) {
        for (const address of hostsOf(net)) {
          for (const port of spec.ports)
            add({ address, port, host: address, scheme, via: 'network' });
        }
      }
    }

    const hits: { index: number; found: Found }[] = [];
    let next = 0;
    const worker = async () => {
      while (!signal.aborted && next < candidates.length) {
        const index = next++;
        const c = candidates[index];
        if (!c) break;
        const m = await check(spec, c, deps.get, signal);
        if (!m.match || signal.aborted) continue;
        hits.push({
          index,
          found: {
            url: `${c.scheme}://${c.host}:${c.port}`,
            product: opts.product,
            name: m.name,
            version: m.version,
            via: c.via,
          },
        });
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(RUN_LIMITS.concurrency, candidates.length) }, worker),
    );
    hits.sort((a, b) => a.index - b.index);
    // 172.16/12 is where Docker puts its bridge networks.
    const isBridgeRange = (ip: string) => ip.startsWith('172.') && discoverable(ip, classify);
    return {
      found: hits.map((h) => h.found),
      looked: {
        names: spec.hostnames ?? [],
        gateway,
        broadcast: spec.broadcast === 'jellyfin',
        networks: opts.network ? nets.map((n) => n.network) : [],
        ports: spec.ports,
        bridge: deps.inDocker() && nets.length > 0 && nets.every((n) => isBridgeRange(n.self)),
      },
      stoppedEarly,
      targets: candidates.length,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}
