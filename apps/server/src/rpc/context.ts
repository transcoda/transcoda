import type { BlockList } from 'node:net';
import type { Capabilities, User } from '@transcoda/contract';
import type { Permission, TokenScope } from '@transcoda/shared';
import type { Database } from 'better-sqlite3';
import type { AuditService } from '../auth/audit.ts';
import type { OidcService } from '../auth/oidc/flow.ts';
import type { LoginRateLimiter } from '../auth/rate-limit.ts';
import type { SessionService } from '../auth/sessions.ts';
import type { TokenService } from '../auth/tokens.ts';
import type { GpuLoadSampler } from '../capabilities/gpu-load.ts';
import type { EngineService } from '../engine/engine.ts';
import type { WorkerHub } from '../engine/remote/hub.ts';
import type { SavingsService } from '../engine/savings/savings.ts';
import type { MetricsService } from '../metrics/service.ts';
import type { NodeRegistry } from '../nodes/registry.ts';
import type { Config } from '../platform/config.ts';
import type { Logger } from '../platform/logger.ts';
import type { PluginDiscoveryService } from '../plugins/discovery/discovery.ts';
import type { PluginService } from '../plugins/service/service.ts';
import type { ScriptHost } from '../script-host/script-host.ts';
import type { SettingsDeps } from '../settings.ts';
import type { AppUpdateChecker } from '../system/app-update.ts';
import type { HealthService } from '../system/health.ts';
import type { WorkflowService } from '../workflows/service.ts';

/**
 * The caller. `permissions` is what it may do: a session's role's permissions, or a token's
 * effective scopes (its scopes that the owner's role grants now; `scopes` is the same list).
 */
export type AuthContext =
  | { kind: 'none' }
  | { kind: 'session'; user: User; sessionIdHash: string; permissions: readonly Permission[] }
  | {
      kind: 'token';
      user: User;
      tokenId: string;
      /** The token's name, for records that say "via token '<name>'". */
      tokenName: string;
      scopes: TokenScope[];
      permissions: readonly Permission[];
    };

// Single definition; later tasks add fields (capabilities). Built by `createAppDeps` (app/deps.ts).
export interface AppDeps {
  config: Config;
  db: Database;
  version: string;
  allowedHosts: () => string[];
  trustedProxies: BlockList;
  secretKey: Buffer;
  /** The app's own install folder (hidden from the folder picker); null when it resolved to `/`. */
  installDir: string | null;
  /** Path of the generated `third-party.json` (may not exist in a dev checkout). */
  thirdPartyFile: string;
  sessions: SessionService;
  tokens: TokenService;
  /** The audit log: who changed what (record through `rpc/audit.ts` in procedures). */
  audit: AuditService;
  limiter: LoginRateLimiter;
  /**
   * Single sign-on (docs/users.md, "Single sign-on"); null when TRANSCODA_OIDC_ISSUER is unset, or
   * TRANSCODA_PUBLIC_URL is (the redirect URI is made from it).
   */
  oidc: OidcService | null;
  setupRequired: () => boolean;
  /** Cached ffmpeg probe result (probed once at startup). */
  capabilities: () => Capabilities;
  /** NVENC/NVDEC load over the last hour; started by bootstrap, stopped at close. */
  gpuLoad: GpuLoadSampler;
  /** Whether a newer release exists; started by bootstrap, stopped at close. */
  appUpdate: AppUpdateChecker;
  /** The app's logger (handlers never pass secrets to it). */
  log: Logger;
  /** Clock shared by the services (injectable for tests). */
  now: () => Date;
  /** Node definitions (core, plus plugins later). */
  nodes: NodeRegistry;
  workflows: WorkflowService;
  /** Queueing, scheduler, pipeline and events; started by bootstrap (tests start it themselves). */
  engine: EngineService;
  /** Remote workers' leases (docs/workers.md); its sweep is started by bootstrap. */
  workers: WorkerHub;
  /** Likely-savings estimates, one per library, in the background; stopped at shutdown. */
  savings: SavingsService;
  /** Installed plugins: started by bootstrap (tests start it themselves), stopped at shutdown. */
  plugins: PluginService;
  /** The Script node sandbox process (docs/dev/scripts.md); null when TRANSCODA_SCRIPTS=false. */
  scripts?: ScriptHost | null;
  /** Auto-discover for plugin integrations: one search at a time, rate-limited per user. */
  discovery: PluginDiscoveryService;
  /** Deep health check for monitors (`GET /system/health?deep=1`), cached for 10 s. */
  health: HealthService;
  /** `/metrics` and `system.status`: one snapshot, cached for 5 s. */
  metrics: MetricsService;
  /** What the settings service reads and writes through (`settings.get` / `settings.update`). */
  settings: SettingsDeps;
}

export interface ServerContext {
  req: Request;
  // Injected by ResponseHeadersPlugin (compatible with ResponseHeadersPluginContext).
  resHeaders?: Headers;
  remoteAddr: string;
  auth: AuthContext;
  deps: AppDeps;
  /** Set when the call comes from an MCP tool (`mcp/handler.ts`); the audit log says "via MCP". */
  via?: 'mcp';
}

/** The API token a call came through, for a record's who-did-what; null for a session. */
export function tokenIdOf(auth: AuthContext): string | null {
  return auth.kind === 'token' ? auth.tokenId : null;
}
