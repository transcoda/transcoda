import {
  JsonValueSchema,
  PathMappingSchema,
  PLUGIN_NAME_PATTERN,
  PluginManifestSchema,
  PluginNetworkSchema,
  PluginNotesSchema,
  PluginStateSchema,
  PluginTestedWithSchema,
} from '@transcoda/shared';
import { z } from 'zod';
import { NodeKindSchema } from './nodes.ts';
import { WorkflowRefSchema } from './workflows.ts';

/**
 * How outputs show a stored secret; saving `{ set: true }` for a field keeps the stored value.
 * `endsWith` is the secret's last four characters, only for a secret long enough that they give
 * nothing useful away, so a person can tell which key is stored.
 */
export const SecretMarkerSchema = z.strictObject({
  set: z.boolean(),
  endsWith: z.string().length(4).optional(),
});

const PluginNameSchema = z.string().regex(PLUGIN_NAME_PATTERN);

/** Why the signed blocklist stops a plugin or build; null when it does not. */
export const BlockedSchema = z
  .object({ reason: z.string(), url: z.string().nullable() })
  .nullable();

const PluginTestKindSchema = z.enum([
  'unreachable',
  'unauthorized',
  'wrong-product',
  'too-old',
  'other',
]);

/** Never carries settings or secrets: those only travel through `plugins.settings*`. */
export const PluginSummarySchema = z.object({
  name: PluginNameSchema,
  version: z.string(),
  enabled: z.boolean(),
  state: PluginStateSchema,
  stateReason: z.string().nullable(),
  nextRestartAt: z.iso.datetime().nullable(),
  /** Set when the blocklist names the installed build (it is stopped, or refused when enabled). */
  blocked: BlockedSchema,
  nodes: z.array(z.string()),
  hasIntegration: z.boolean(),
  /** The newest compatible catalog version, when newer than the installed one. */
  updateAvailable: z.string().nullable(),
  /**
   * A development plugin (plugin developer mode, or TRANSCODA_DEV_PLUGINS): unsigned, from no
   * catalog, never persisted. The UI marks it "Development".
   */
  development: z.boolean(),
  catalogUrl: z.string().nullable(),
  installedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** The manifest's SVG icon; show it only as an image, never as markup. Null: none. */
  icon: z.string().nullable(),
  /**
   * Where the installed build may send requests through Transcoda's HTTP client (its manifest's
   * `network`); empty: none. Null: the build predates the list (SDK 1.3.0).
   */
  network: PluginNetworkSchema.nullable(),
  /**
   * The installed build is a declarative document (requests only, no plugin code): its manifest
   * says so, the catalog entry agreed and its bytes were checked at install, and every start
   * checks them and how the host loaded them again. The UI says "No plugin code" only for this.
   */
  declarative: z.boolean(),
  /**
   * The service builds the installed release was tested against (its manifest's `testedWith`,
   * held to the catalog entry at install). Null: the release does not say. Information only.
   */
  testedWith: PluginTestedWithSchema.nullable(),
  /** Workflows whose current or active version uses its nodes (`active`: the active one does). */
  usedBy: z.array(WorkflowRefSchema.extend({ active: z.boolean() })),
  /**
   * How the last stored connection test went (a save's test, or a test of the saved values);
   * never its message, which only `plugins.settingsGet` carries. Null: never tested.
   */
  lastTest: z
    .object({ at: z.iso.datetime(), ok: z.boolean(), kind: PluginTestKindSchema.nullable() })
    .nullable(),
});
export type PluginSummary = z.infer<typeof PluginSummarySchema>;

export const PluginIntegrationSchema = z.object({
  id: z.string(),
  title: z.string(),
  settingsSchema: JsonValueSchema,
  requires: z.object({ product: z.string(), minVersion: z.string() }).nullable(),
  /**
   * Set when the stored manifest describes how to find the service (`plugins.discover`): the url
   * setting a find fills. Absent: no Auto-discover.
   */
  discovery: z.object({ setting: z.string() }).optional(),
});

/** How a trigger's caller presents its API token: as the Basic auth password, or in a header. */
export const PluginTriggerAuthSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('basic') }),
  z.object({ kind: z.literal('header'), header: z.string() }),
]);
export type PluginTriggerAuth = z.infer<typeof PluginTriggerAuthSchema>;

export const PluginTriggerSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  icon: z.string(),
  /** The webhook's path (`/api/triggers/<plugin>/<trigger>`); callers POST to it. */
  path: z.string(),
  /** The whole webhook URL, from `TRANSCODA_PUBLIC_URL`; null when that is not set. */
  url: z.string().nullable(),
  /** Null: the plugin announced an auth this Transcoda does not know, so the webhook never runs. */
  auth: PluginTriggerAuthSchema.nullable(),
});

export const PluginDetailSchema = PluginSummarySchema.extend({
  manifest: PluginManifestSchema,
  integration: PluginIntegrationSchema.nullable(),
  triggers: z.array(PluginTriggerSchema),
  provenance: z.object({
    sha256: z.string(),
    attestation: z.string().nullable(),
    coreTested: z.array(z.string()),
    /** Id of the key that verified the bundle at install; null: installed unsigned. */
    signedBy: z.string().nullable(),
    /**
     * The workflow identity whose build attestation core verified at install or update; null:
     * not checked (a custom catalog, a dev plugin, or installed before core checked).
     */
    attestedBy: z.string().nullable(),
  }),
});
export type PluginDetail = z.infer<typeof PluginDetailSchema>;

export const PluginsListOutputSchema = z.object({
  plugins: z.array(PluginSummarySchema),
  /**
   * Plugins that are not installed but whose nodes workflows use (by the `<plugin>:` prefix of
   * the node types), with those workflows; sorted by name.
   */
  missing: z.array(z.object({ name: PluginNameSchema, workflows: z.array(WorkflowRefSchema) })),
  /**
   * Plugin developer mode: `on` while it is in force (the Settings switch and
   * TRANSCODA_PLUGIN_DEV_DIR), and the folder's bundles that are not loaded, each with the reason
   * (`file` relative to the folder).
   */
  development: z.object({
    on: z.boolean(),
    refused: z.array(z.object({ file: z.string(), reason: z.string() })),
  }),
});

export const PluginNameInputSchema = z.object({ name: PluginNameSchema });
export const PluginInstallInputSchema = z.object({
  name: PluginNameSchema,
  version: z.string(),
  catalogUrl: z.url(),
});
export const PluginUpdateInputSchema = PluginNameInputSchema.extend({ version: z.string() });
export const PluginUpdateCheckOutputSchema = z.object({
  /**
   * Workflows whose active version (`version`) would stop running after the update: `dropped`,
   * the plugin no longer serves its node version; `behaviour`, its migration changes behavior
   * and is held until a person reviews and activates a new version.
   */
  wouldBreak: z.array(
    WorkflowRefSchema.extend({
      active: z.boolean(),
      version: z.number().int(),
      reason: z.enum(['dropped', 'behaviour']),
    }),
  ),
  /** Workflows whose newest version, not the active one, is affected (it is written for review). */
  needsReview: z.array(WorkflowRefSchema),
  /** The release does not list the node versions it serves, so nothing could be checked. */
  unknown: z.boolean(),
});
export type PluginUpdateCheckOutput = z.infer<typeof PluginUpdateCheckOutputSchema>;
export const PluginRemoveInputSchema = PluginNameInputSchema.extend({ confirm: z.literal(true) });

export const PluginCatalogVersionSchema = z.object({
  version: z.string(),
  sdk: z.string(),
  /** Whether the running core satisfies this version's `sdk` range. */
  compatible: z.boolean(),
  coreTested: z.array(z.string()),
  sha256: z.string(),
  size: z.number().int().nonnegative(),
  attestation: z.string().nullable(),
  /** Url of the bundle's detached signature; null when the catalog carries none. */
  signature: z.string().nullable(),
  releasedAt: z.string(),
  /** Set when the blocklist names this build: it cannot be installed. */
  blocked: BlockedSchema,
  /**
   * Where this build may send requests through Transcoda's HTTP client: fixed origins and url
   * settings the user fills in; empty: none. Null: the build predates the list (SDK 1.3.0).
   */
  network: PluginNetworkSchema.nullable(),
  /**
   * The catalog says this build is a declarative document: requests only, no plugin code. The
   * installer refuses it when its manifest or its bytes say otherwise.
   */
  declarative: z.boolean(),
  /**
   * The service builds this version was tested against (the signed catalog entry's
   * `testedWith`). Null: the catalog does not say. Information only.
   */
  testedWith: PluginTestedWithSchema.nullable(),
  /**
   * What this version changed, from its release (breaking, new, improved, fixed in that order);
   * empty when the catalog carries no notes for it (an older catalog, or a release without any).
   */
  notes: PluginNotesSchema,
  /** The version's release page (a GitHub release), null when the catalog does not say. */
  releaseUrl: z.string().nullable(),
});
export const PluginCatalogEntrySchema = z.object({
  name: PluginNameSchema,
  title: z.string(),
  description: z.string(),
  /** The newest compatible version, null when none is. */
  latest: z.string().nullable(),
  installed: z.string().nullable(),
  versions: z.array(PluginCatalogVersionSchema),
  /** The `latest` version's manifest icon (SVG; show it only as an image). Null: none or unknown. */
  icon: z.string().nullable(),
  /**
   * The nodes the `latest` version adds, from its manifest. Kind and title are null when the
   * manifest predates them; the list is empty when the manifest could not be read.
   */
  nodes: z.array(
    z.object({
      type: z.string(),
      kind: NodeKindSchema.nullable(),
      title: z.string().nullable(),
    }),
  ),
});
export const PluginCatalogOutputSchema = z.object({
  catalogs: z.array(
    z.object({
      catalogUrl: z.string(),
      official: z.boolean(),
      /** Verified against signing keys (false: an unsigned custom catalog). */
      signed: z.boolean(),
      /** Ids of the keys the catalog is verified with; empty when unsigned. */
      keyIds: z.array(z.string()),
      error: z.string().nullable(),
      fetchedAt: z.iso.datetime().optional(),
      plugins: z.array(PluginCatalogEntrySchema),
    }),
  ),
  /** The signed blocklist: where it comes from and how the last check went (fail-open: an error keeps the old list). */
  blocklist: z.object({
    url: z.string(),
    error: z.string().nullable(),
    fetchedAt: z.iso.datetime().nullable(),
    entries: z.number().int().nonnegative(),
    /** The list in force was last fetched more than three days ago (refreshes keep failing). */
    stale: z.boolean(),
  }),
});
export const PluginCatalogInputSchema = z.object({ refresh: z.boolean().default(false) });
export const PluginCatalogAddInputSchema = z.object({
  url: z.url(),
  /**
   * The keys the catalog is signed with, `<keyId>:<64 hex>` comma-separated (the format of
   * TRANSCODA_PLUGIN_CATALOG_KEY); omitted: an unsigned catalog.
   */
  signingKeys: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}:[0-9a-f]{64}(,[A-Za-z0-9._-]{1,64}:[0-9a-f]{64})*$/)
    .optional(),
});

/**
 * `message` and `warnings` are shown to the admin and stored: they must never contain a secret or
 * a request URL.
 */
export const PluginTestOutputSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    message: z.string(),
    version: z.string().optional(),
    warnings: z.array(z.string()).optional(),
    /**
     * Folders (as Transcoda sees them) behind a warning that exist but lie outside every library:
     * a library for one fixes its warning. The warnings carry the same as text.
     */
    notInLibrary: z.array(z.string()).optional(),
  }),
  z.object({
    ok: z.literal(false),
    kind: PluginTestKindSchema,
    message: z.string(),
  }),
]);
export type PluginTestOutput = z.infer<typeof PluginTestOutputSchema>;

export const PluginSettingsGetOutputSchema = z.object({
  /** Every secret is masked as a `SecretMarkerSchema` (`{ set: true }`), never its value. */
  settings: JsonValueSchema,
  lastTest: z.object({ at: z.iso.datetime(), result: PluginTestOutputSchema }).nullable(),
  /** A validation message when the stored settings no longer fit the plugin's schema. */
  needsReview: z.string().nullable(),
});
export type PluginSettingsGetOutput = z.infer<typeof PluginSettingsGetOutputSchema>;
/** A secret field sent as `{ set: true }` keeps the stored value; a string replaces it. */
export const PluginSettingsSaveInputSchema = PluginNameInputSchema.extend({
  settings: JsonValueSchema,
});
export const PluginSettingsTestInputSchema = PluginSettingsSaveInputSchema;

/**
 * Only the plugin and whether to sweep the local network as well: never a host, port, subnet or
 * path. Extra keys are refused.
 */
export const PluginDiscoverInputSchema = z.strictObject({
  name: PluginNameSchema,
  /** Also sweep the /24 of each private interface (the second step). */
  network: z.boolean().default(false),
});
export const DISCOVERY_VIAS = ['name', 'gateway', 'broadcast', 'network'] as const;
/** What a search found and where it looked; never anything a service answered but these fields. */
export const PluginDiscoverOutputSchema = z.object({
  found: z.array(
    z.object({
      /** A private IP literal or a single-label name, with the port. */
      url: z.string(),
      product: z.string(),
      /** The instance name, when the service tells it without a key. */
      name: z.string().nullable(),
      version: z.string().nullable(),
      via: z.enum(DISCOVERY_VIAS),
    }),
  ),
  looked: z.object({
    names: z.array(z.string()),
    gateway: z.string().nullable(),
    broadcast: z.boolean(),
    /** The /24s swept; empty unless `network` was asked for. */
    networks: z.array(z.string()),
    ports: z.array(z.number().int()),
    /** Likely a Docker bridge network, which cannot see the home network. */
    bridge: z.boolean(),
  }),
  /** The 10-second limit ended the search; some addresses were not checked. */
  stoppedEarly: z.boolean(),
});
export type PluginDiscoverOutput = z.infer<typeof PluginDiscoverOutputSchema>;

export const PathMappingTestInputSchema = PluginNameInputSchema.extend({
  mapping: PathMappingSchema,
});
/**
 * `local` must be an existing directory under a library root. `notInLibrary` is set only when it
 * is a directory outside every library (`message` says the same as text): a library for that
 * folder fixes the mapping.
 */
export const PathMappingTestOutputSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  notInLibrary: z.string().optional(),
});
