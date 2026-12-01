// The supervisor's public types: what a plugin runtime is, what the supervisor reports and what
// it is built from. The supervisor itself is supervisor.ts.
import type {
  FetchInput,
  FetchPolicy,
  FetchResult,
  HostReady,
  JsonValue,
  PluginManifest,
  PluginState,
  SupervisorLimits,
} from '@transcoda/shared';
import type { PluginIsolation } from '../../platform/config.ts';
import type { Logger } from '../../platform/logger.ts';
import type { ProcessIdentity } from './isolation.ts';
import type { ChildLike, ForkOptions } from './process.ts';

export interface PluginRuntime {
  name: string;
  version: string;
  bundlePath: string;
  sha256: string;
  manifest: PluginManifest;
  /** Opened (decrypted) settings. */
  settings: Record<string, JsonValue>;
  policy: FetchPolicy;
  enabled: boolean;
  /** false: the host runs as the server's user even when isolation is configured (dev plugins). Default true. */
  isolated?: boolean | undefined;
  /** Top-level secret setting keys, when the caller knows them; until `ready` brings the schema, every string value is treated as a secret. */
  secretKeys?: string[] | undefined;
}

/** A started-but-unadopted process of a new version (see `startCandidate`). */
export interface Candidate {
  ready: HostReady;
  /** The new version takes over (the old process is stopped); a disabled plugin only takes the new bundle. */
  commit(): Promise<void>;
  /** Stops the process without ever adopting it. */
  discard(): Promise<void>;
}

export interface PluginStatus {
  name: string;
  state: PluginState;
  stateReason: string | null;
  pid: number | null;
  nextRestartAt: string | null;
  crashes: number;
}

/** Structural view of Task 4/6b's FetchProxy (Task 11 passes the real class). */
export interface PluginFetcher {
  fetch(
    input: FetchInput,
    opts: {
      signal?: AbortSignal | undefined;
      override?: FetchPolicy | undefined;
      secrets?: Record<string, string> | undefined;
    },
  ): Promise<FetchResult>;
  setPolicy(p: FetchPolicy): void;
  /** The plugin's own secret values by field path; throws (field names only) when two paths are ambiguous. */
  setSecrets(values: Record<string, string>): void;
}

export interface SupervisorDeps {
  limits: SupervisorLimits;
  hostPath: string;
  now(): Date;
  log: Logger;
  fork?: (opts: ForkOptions) => ChildLike;
  rssOf?: (pid: number) => Promise<number | null>;
  rssPollMs?: number;
  fetchProxyFor(name: string, policy: FetchPolicy): PluginFetcher;
  /**
   * Before every (re)start: a reason not to start (the bundle changed on disk), or the bundle path
   * to run (the verified copy, which may be staged elsewhere for the plugin user).
   */
  verify?(
    rt: PluginRuntime,
  ): Promise<{ ok: true; bundlePath: string } | { ok: false; reason: string }>;
  /** Hosts run as this user (via setpriv); null or absent: as the server's user. */
  isolation?: PluginIsolation | null | undefined;
  /** Reads a host's OS identity for the post-start isolation check (default: `/proc/<pid>/status`). */
  identityOf?: ((pid: number | undefined) => Promise<ProcessIdentity | null>) | undefined;
  /** Whether a process still runs under a plugin uid before it is reused (default: `/proc`). */
  uidInUse?: ((uid: number) => Promise<boolean>) | undefined;
  /** Host with an inspector (dev only). */
  inspect?: boolean | undefined;
  onState(status: PluginStatus): void;
  onLog(
    name: string,
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    jobId: string | null,
  ): void;
}
