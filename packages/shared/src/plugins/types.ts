import { z } from 'zod';
import { PluginDiscoverySchema } from './discovery.ts';
import { PluginTestedWithSchema } from './tested-with.ts';

/**
 * Finish actions run in this order: `render` (core-only) encodes the result, the write is `write`;
 * plugin actions slot around it.
 */
export const FINISH_PHASES = [
  'render',
  'gate',
  'write',
  'library-manager',
  'media-server',
  'notify',
] as const;
export type FinishPhase = (typeof FINISH_PHASES)[number];
export const FinishPhaseSchema = z.enum(FINISH_PHASES);

export function finishPhaseRank(p: FinishPhase): number {
  return FINISH_PHASES.indexOf(p);
}

/** restarting = crashed, backoff pending; stopped = gave up or fatal on start. */
export const PLUGIN_STATES = ['starting', 'running', 'restarting', 'stopped', 'disabled'] as const;
export type PluginState = (typeof PLUGIN_STATES)[number];
export const PluginStateSchema = z.enum(PLUGIN_STATES);

/** The catalog `name` and the `<plugin>:` prefix of node types. */
export const PLUGIN_NAME_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/** Refused as plugin names: they would collide with `/plugins/catalog` and `/plugins/catalogs`. */
export const RESERVED_PLUGIN_NAMES = ['catalog', 'catalogs'] as const;

export const HOOK_EVENT_NAMES = ['onJobDone', 'onJobFailed', 'afterReplace'] as const;
export const HookEventNameSchema = z.enum(HOOK_EVENT_NAMES);
export type HookEventName = z.infer<typeof HookEventNameSchema>;

/** Longest icon accepted, in characters: an icon is a small mark, not a picture. */
export const PLUGIN_ICON_MAX_LENGTH = 16_384;

/**
 * SVG markup (an optional XML declaration, then `<svg`). Shown only as an image
 * (`<img src="data:image/svg+xml,…">`), where SVG cannot run scripts or load anything, never
 * inserted into the page as markup.
 */
export const PluginIconSchema = z
  .string()
  .max(PLUGIN_ICON_MAX_LENGTH)
  .regex(/^\s*(<\?xml[^>]*\?>\s*)?<svg[\s>]/, 'icon must be SVG markup')
  // A lone surrogate cannot be URI-encoded: the page could not turn the icon into an image.
  .refine((s) => s.isWellFormed(), 'icon must be well-formed text');

function isHttpOrigin(s: string): boolean {
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === s;
  } catch {
    return false;
  }
}

/**
 * One place a plugin's integration may send requests to, derived from its `allowedOrigins`: a
 * fixed origin, or a url setting the user fills in (named by the setting's label).
 */
export const PluginNetworkEntrySchema = z.union([
  z.strictObject({
    origin: z.string().max(2048).refine(isHttpOrigin, 'origin must be an http(s) origin'),
  }),
  z.strictObject({ setting: z.string().min(1).max(200), label: z.string().min(1).max(200) }),
]);
export type PluginNetworkEntry = z.infer<typeof PluginNetworkEntrySchema>;
/** Most entries a manifest's network list holds; the SDK refuses an integration with more. */
export const MAX_PLUGIN_NETWORK = 64;
/** Empty: the plugin makes no requests through Transcoda's HTTP client. */
export const PluginNetworkSchema = z.array(PluginNetworkEntrySchema).max(MAX_PLUGIN_NETWORK);

/** The kinds of release note, in the order a release lists them. */
export const PLUGIN_NOTE_TYPES = ['breaking', 'new', 'improved', 'fixed'] as const;
/** Most notes a catalog version carries (the catalog builder keeps the first ones). */
export const MAX_PLUGIN_NOTES = 20;
/** Longest note text, in UTF-16 code units (the catalog builder cuts a longer one). */
export const MAX_PLUGIN_NOTE_TEXT = 500;
/**
 * One release note of a catalog version (the catalog's `notes`, read from its GitHub release):
 * plain text, no Markdown.
 */
export const PluginNoteSchema = z.strictObject({
  type: z.enum(PLUGIN_NOTE_TYPES),
  text: z.string().min(1).max(MAX_PLUGIN_NOTE_TEXT),
});
export type PluginNote = z.infer<typeof PluginNoteSchema>;
export const PluginNotesSchema = z.array(PluginNoteSchema).max(MAX_PLUGIN_NOTES);

export const PluginManifestSchema = z.object({
  name: z
    .string()
    .regex(PLUGIN_NAME_PATTERN)
    .refine((n) => !(RESERVED_PLUGIN_NAMES as readonly string[]).includes(n), {
      message: 'plugin name is reserved',
    }),
  /** Semver; checked server-side. */
  version: z.string(),
  sdk: z.string().min(1),
  nodes: z.array(z.string()),
  /** Every node's current version and the migration links it serves; absent from older bundles. */
  nodeVersions: z
    .array(
      z.object({
        type: z.string(),
        version: z.number().int().positive(),
        migrations: z.array(
          z.object({
            from: z.number().int(),
            to: z.number().int(),
            risk: z.enum(['safe', 'behaviour']),
          }),
        ),
      }),
    )
    .optional(),
  /**
   * Every node's kind (a NODE_KINDS word) and title, so the catalog can show what a plugin adds
   * before it is installed; absent from older bundles.
   */
  nodeInfo: z.array(z.object({ type: z.string(), kind: z.string(), title: z.string() })).optional(),
  integration: z.string().nullable(),
  triggers: z.array(z.string()),
  hooks: z.array(HookEventNameSchema),
  /** The plugin's own icon; absent: the UI shows a monogram. */
  icon: PluginIconSchema.optional(),
  /**
   * Where the plugin's integration may send requests (SDK 1.3.0+, derived from `allowedOrigins`);
   * absent from older manifests.
   */
  network: PluginNetworkSchema.optional(),
  /**
   * How core can find the integration's service on the network (SDK 1.7.0, the integration's
   * `discovery`); absent: no discovery, and from older manifests.
   */
  discovery: PluginDiscoverySchema.optional(),
  /**
   * The plugin is a declarative document, not JavaScript (SDK 1.12.0, set by `pluginManifest` for
   * a `declarativePlugin`). A claim only: the installer holds it to the catalog entry and the
   * bundle's bytes, and the start check to how the host loaded it. Absent: a code plugin, or a
   * document built before the claim existed (shown without it). Older cores drop the key.
   */
  declarative: z.boolean().optional(),
  /**
   * The service builds this release was tested against (SDK 1.12.0, `PluginTestedWithSchema`):
   * release metadata the plugin release writes from its recorded test matrix, never announced by
   * the bundle. The installer holds it to the catalog entry and drops it when the entry does not
   * carry it. Absent: not said (third-party plugins, older releases). Older cores drop the key.
   */
  testedWith: PluginTestedWithSchema.optional(),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const PathMappingSchema = z.object({
  remote: z.string().startsWith('/'),
  local: z.string().startsWith('/'),
});
export type PathMapping = z.infer<typeof PathMappingSchema>;

export const SECRET_PLACEHOLDER = '[redacted]';

export interface SupervisorLimits {
  callTimeoutMs: number;
  finishRunTimeoutMs: number;
  testTimeoutMs: number;
  triggerTimeoutMs: number;
  hookTimeoutMs: number;
  startTimeoutMs: number;
  heapMb: number;
  rssMb: number;
  backoffMinMs: number;
  backoffMaxMs: number;
  stableMs: number;
  maxCrashes: number;
  crashWindowMs: number;
  fetchDefaultTimeoutMs: number;
  fetchMaxTimeoutMs: number;
  fetchConcurrency: number;
  fetchPerSecond: number;
  fetchBodyBytes: number;
  cacheEntries: number;
  cacheBytes: number;
  /** Plugin host processes that may run at once; a start past it is refused (the plugin is `stopped`). */
  maxHosts: number;
  /** After a call is cancelled, how long the host gets to finish it before it is killed (never past the call's timeout). */
  cancelGraceMs: number;
}

export const DEFAULT_LIMITS: SupervisorLimits = {
  callTimeoutMs: 30_000,
  finishRunTimeoutMs: 300_000,
  testTimeoutMs: 20_000,
  triggerTimeoutMs: 5_000,
  hookTimeoutMs: 30_000,
  startTimeoutMs: 60_000,
  heapMb: 128,
  rssMb: 256,
  backoffMinMs: 1_000,
  backoffMaxMs: 60_000,
  stableMs: 300_000,
  maxCrashes: 3,
  crashWindowMs: 600_000,
  fetchDefaultTimeoutMs: 15_000,
  fetchMaxTimeoutMs: 300_000,
  fetchConcurrency: 2,
  fetchPerSecond: 10,
  fetchBodyBytes: 16_777_216,
  cacheEntries: 1_000,
  cacheBytes: 8_388_608,
  maxHosts: 16,
  cancelGraceMs: 5_000,
};

export interface FetchPolicy {
  /** Resolved origins. */
  allowedOrigins: string[];
  allowInsecureTls: boolean;
  /**
   * The integration's secret url settings (`secretUrl()`, SDK 1.12): the proxy puts such a
   * secret only at the start of a request url, and only for its own origin. None when absent.
   */
  secretUrls?: string[] | undefined;
}
