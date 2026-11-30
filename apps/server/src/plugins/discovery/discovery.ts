import { lookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import type { PluginDetail } from '@transcoda/contract';
import type { Logger } from '../../platform/logger.ts';
import { PluginServiceError } from '../errors.ts';
import { jellyfinBroadcast } from './jellyfin-udp.ts';
import { probeGet } from './probe.ts';
import { type DiscoverResult, type DiscoveryDeps, runDiscovery } from './run.ts';

export type { DiscoverResult, DiscoveryDeps } from './run.ts';

// Auto-discover for a plugin's integration: the admin asks, core searches with the plugin's
// checked manifest description, and answers only what it found (docs/dev/plugins-host.md,
// "Discovery"). Plugins are never called and see none of it.

/** Fixed limits, not settings. */
export const DISCOVERY_LIMITS = {
  /** Runs a user may start in `windowMs` (cached answers do not count). */
  perUser: 6,
  windowMs: 600_000,
  /** How long a plugin's answer is reused (a double click, a re-render). */
  cacheMs: 60_000,
  /** What a refused caller is told to wait while another run is going. */
  busyRetrySeconds: 10,
} as const;

/** Too many runs: another one is going, or the user's window is full. */
export class DiscoveryRateLimited extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(message);
    this.name = 'DiscoveryRateLimited';
  }
}

export const defaultDiscoveryDeps: DiscoveryDeps = {
  interfaces: () => networkInterfaces(),
  routeTable: () => readFile('/proc/net/route', 'utf8').catch(() => null),
  resolve: (name) => lookup(name, { all: true, family: 4 }),
  get: probeGet,
  broadcast: jellyfinBroadcast,
  inDocker: () => existsSync('/.dockerenv'),
};

export interface PluginDiscoveryServiceDeps {
  /** The installed plugin with its stored, catalog-checked manifest. */
  plugin(name: string): PluginDetail | null;
  log: Logger;
  now(): number;
  run?: DiscoveryDeps | undefined;
}

export class PluginDiscoveryService {
  private running = false;
  private readonly runsByUser = new Map<string, number[]>();
  private readonly cache = new Map<string, { at: number; result: DiscoverResult }>();

  constructor(private readonly deps: PluginDiscoveryServiceDeps) {}

  /**
   * Searches for the plugin's service. `network` adds the sweep of the local /24s. Only the
   * plugin's name and that flag come from the caller: hosts, ports and paths come from the
   * stored manifest and the server's own interfaces.
   */
  async discover(
    name: string,
    network: boolean,
    userId: string,
    signal?: AbortSignal,
  ): Promise<DiscoverResult> {
    const detail = this.deps.plugin(name);
    if (!detail) throw new PluginServiceError('not-found', `plugin ${name} is not installed`);
    // Only the stored manifest, which the installer checked against the catalog (never `ready`).
    const spec = detail.manifest.discovery;
    if (!spec || !detail.integration) {
      throw new PluginServiceError('not-found', `plugin ${name} cannot be discovered`);
    }
    const now = this.deps.now();
    const key = `${name}\n${network}`;
    const cached = this.cache.get(key);
    if (cached && now - cached.at < DISCOVERY_LIMITS.cacheMs) return cached.result;
    if (this.running) {
      throw new DiscoveryRateLimited(
        'A search is already running',
        DISCOVERY_LIMITS.busyRetrySeconds,
      );
    }
    const recent = (this.runsByUser.get(userId) ?? []).filter(
      (t) => now - t < DISCOVERY_LIMITS.windowMs,
    );
    if (recent.length >= DISCOVERY_LIMITS.perUser) {
      const oldest = recent[0] ?? now;
      throw new DiscoveryRateLimited(
        'Too many searches',
        Math.max(1, Math.ceil((oldest + DISCOVERY_LIMITS.windowMs - now) / 1000)),
      );
    }
    this.runsByUser.set(userId, [...recent, now]);
    this.running = true;
    const started = this.deps.now();
    try {
      const result = await runDiscovery(
        spec,
        { product: detail.integration.title, network, signal },
        this.deps.run ?? defaultDiscoveryDeps,
      );
      // Counts only: the addresses found are detail, and what the services answered is never kept.
      this.deps.log.info({
        msg: 'plugin discovery',
        plugin: name,
        user: userId,
        network,
        targets: result.targets,
        found: result.found.length,
        ms: this.deps.now() - started,
        stoppedEarly: result.stoppedEarly,
      });
      if (result.found.length > 0) {
        this.deps.log.debug?.({
          msg: 'plugin discovery found',
          plugin: name,
          urls: result.found.map((f) => f.url),
        });
      }
      if (!signal?.aborted) this.cache.set(key, { at: this.deps.now(), result });
      return result;
    } finally {
      this.running = false;
    }
  }
}
