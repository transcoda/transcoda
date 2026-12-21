import {
  AUDIT_RETENTION_DAYS_MAX,
  AUDIT_RETENTION_DAYS_MIN,
  LaneSchema,
  USER_LINK_DAYS_MAX,
  USER_LINK_DAYS_MIN,
} from '@transcoda/shared';
import { z } from 'zod';
import { RoleSchema } from './user.ts';

export const ThemeSchema = z.enum(['system', 'dark', 'light']);
export type Theme = z.infer<typeof ThemeSchema>;

/** Where a value comes from; the UI words it (sourceText). */
export const SettingSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('default') }), // no DB row
  z.object({ kind: z.literal('database') }), // a settings row
  z.object({ kind: z.literal('env'), variable: z.string() }), // read-only
  z.object({ kind: z.literal('setup') }), // allowed host recorded at setup
  z.object({ kind: z.literal('built-in') }), // localhost etc., fixed lanes
]);
export type SettingSource = z.infer<typeof SettingSourceSchema>;

/** The longest "Test encodes kept for" may keep a test-encode output, in hours. */
export const TEST_ENCODE_KEEP_HOURS_MAX = 72;

/** The GPU part of an encoding-device value: an NVIDIA index or an Intel or AMD PCI address. */
const GPU_ID_PATTERN = 'nvidia:\\d{1,3}|(intel|amd):[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\\.[0-7]';
/** A GPU id: `nvidia:<index>`, `intel:<pci address>` or `amd:<pci address>`. */
export const GpuIdSchema = z.string().regex(new RegExp(`^(${GPU_ID_PATTERN})$`));

/**
 * An "Encoding device" value: `auto`, `cpu`, an NVIDIA GPU by its nvidia-smi index or an Intel or
 * AMD GPU by its PCI address.
 */
export const EncodeDeviceSchema = z.string().regex(new RegExp(`^(auto|cpu|${GPU_ID_PATTERN})$`));

/** An editable value: what is used now, the default, and why. */
const editable = <T extends z.ZodType>(v: T) =>
  z.object({ value: v, default: v, source: SettingSourceSchema });
/** An env-only value: effective value (the default when unset), the variable, whether it is set. */
const fromEnv = <T extends z.ZodType>(v: T) =>
  z.object({ value: v, variable: z.string(), set: z.boolean() });

/**
 * Single sign-on as the TRANSCODA_OIDC_* variables set it (docs/env.md), read-only. Each value is
 * the one in use (the default when unset); with no issuer, the defaults. Never the client secret:
 * only whether one is set.
 */
export const SsoSettingsSchema = z.object({
  /** `on`; `off` without TRANSCODA_OIDC_ISSUER; `no-public-url` with one but no TRANSCODA_PUBLIC_URL. */
  status: z.enum(['on', 'off', 'no-public-url']),
  /** TRANSCODA_OIDC_ISSUER; null when unset. */
  issuer: fromEnv(z.string().nullable()),
  /** TRANSCODA_OIDC_CLIENT_ID; null when unset. */
  clientId: fromEnv(z.string().nullable()),
  /** Whether TRANSCODA_OIDC_CLIENT_SECRET (or `variable`, its `_FILE`) is set. Never the value. */
  clientSecret: fromEnv(z.boolean()),
  /** TRANSCODA_OIDC_NAME */
  name: fromEnv(z.string()),
  /** TRANSCODA_OIDC_SCOPES */
  scopes: fromEnv(z.array(z.string())),
  /** TRANSCODA_OIDC_GROUPS_CLAIM */
  groupsClaim: fromEnv(z.string()),
  /** TRANSCODA_OIDC_ROLE_MAP, most powerful role first; null: roles are set by hand only. */
  roleMap: fromEnv(
    z
      .array(
        z.object({
          role: RoleSchema,
          /** The provider's group names; null: withheld, needs users:manage. */
          groups: z.array(z.string()).nullable(),
        }),
      )
      .nullable(),
  ),
  /** TRANSCODA_OIDC_AUTO_CREATE */
  autoCreate: fromEnv(z.boolean()),
  /** TRANSCODA_OIDC_LOGOUT */
  logout: fromEnv(z.enum(['local', 'idp'])),
  /** TRANSCODA_OIDC_SESSION_DAYS */
  sessionDays: fromEnv(z.number().int()),
});
export type SsoSettings = z.infer<typeof SsoSettingsSchema>;

export const SettingsSchema = z.object({
  general: z.object({
    /** null: no name (the top bar shows none). */
    serverName: editable(z.string().nullable()),
    theme: editable(ThemeSchema),
    /** TRANSCODA_PUBLIC_URL */
    publicUrl: fromEnv(z.string().nullable()),
    allowedHosts: z.array(z.object({ host: z.string(), source: SettingSourceSchema })),
  }),
  queue: z.object({
    /** Changed through queue.pause / queue.resume, not settings.update. */
    paused: z.boolean(),
    /** Built in: encode, quick. */
    lanes: z.array(z.object({ id: LaneSchema, label: z.string() })),
    /** TRANSCODA_HEALTH_STALL_HOURS */
    stallHours: fromEnv(z.number()),
    /** TRANSCODA_HEALTH_MIN_FREE_GB (or the older TRANSCODA_HEALTH_MIN_FREE_GIB), in bytes. */
    minFreeBytes: fromEnv(z.number()),
    /** "Test encodes kept for", hours; 0 deletes a test output right after measuring. */
    testEncodeKeepHours: editable(z.number()),
    /** "Encoding device": `auto`, `cpu`, `nvidia:<index>`, `intel:<pci>` or `amd:<pci>`; decoding follows it. */
    encodeDevice: editable(z.string()),
    /** Its choices: auto, CPU only, each detected GPU, and a stored GPU that is gone (`missing`). */
    encodeDevices: z.array(z.object({ id: z.string(), label: z.string(), missing: z.boolean() })),
    /** "GPU order": GPU ids, first is tried first; empty is the default order (NVIDIA, then Intel). */
    gpuOrder: editable(z.array(z.string())),
    /** Every GPU the order can name: the ones auto can encode on, and stored ones that are gone or cannot encode (`missing`). */
    gpus: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        vendor: z.enum(['nvidia', 'intel', 'amd']),
        missing: z.boolean(),
      }),
    ),
    /**
     * Workflows whose active version pins Encode video to a `*_nvenc` or `*_qsv` encoder, so their
     * jobs only run on that vendor's GPUs. Empty unless GPUs of two vendors are usable.
     */
    pinnedVendorWorkflows: z.array(
      z.object({ id: z.string(), name: z.string(), encoder: z.string() }),
    ),
  }),
  recycle: z.object({
    retentionDays: editable(z.number()),
    maxFreePercent: editable(z.number()),
    usage: z.object({ files: z.number().int(), bytes: z.number().int() }),
  }),
  plugins: z.object({
    callTimeoutMs: editable(z.number().int()),
    /** Read-only here. */
    finishRunTimeoutMs: z.object({ value: z.number().int(), source: SettingSourceSchema }),
    isolation: z.object({
      mode: z.enum(['separate-user', 'same-user', 'not-required']),
      variable: z.literal('TRANSCODA_PLUGIN_ISOLATION'),
    }),
    /**
     * Plugin developer mode: unsigned bundles from `devDir` load, marked Development. Off by
     * default; changed only here, in a person's session (never by an API token or over MCP), and
     * in force only while `devDir` (TRANSCODA_PLUGIN_DEV_DIR) is set too.
     */
    devMode: editable(z.boolean()),
    /** TRANSCODA_PLUGIN_DEV_DIR: the folder of development bundles; null when unset. */
    devDir: fromEnv(z.string().nullable()),
  }),
  audit: z.object({
    /** "Keep entries for": audit log entries older than this many days are removed. */
    retentionDays: editable(z.number()),
  }),
  users: z.object({
    /** "Links stay valid for": days a new invite or password-reset link can be used. */
    linkDays: editable(z.number()),
    sso: SsoSettingsSchema,
  }),
  about: z.object({ version: z.string(), node: z.string() }),
});
export type Settings = z.infer<typeof SettingsSchema>;

/**
 * The allow-list: only these fields, each validated; at least one. The server maps each field to
 * its settings row key; '' for serverName is stored as null.
 */
export const SettingsUpdateInputSchema = z
  .object({
    serverName: z
      .string()
      .trim()
      .max(64)
      .regex(/^[^\p{C}]*$/u)
      .nullable(),
    theme: ThemeSchema,
    recycleRetentionDays: z.number().int().min(0).max(3650),
    recycleMaxFreePercent: z.number().int().min(0).max(100),
    pluginCallTimeoutMs: z.number().int().min(1_000).max(3_600_000),
    testEncodeKeepHours: z.number().int().min(0).max(TEST_ENCODE_KEEP_HOURS_MAX),
    encodeDevice: EncodeDeviceSchema,
    gpuOrder: z.array(GpuIdSchema).max(16),
    pluginDevMode: z.boolean(),
    auditRetentionDays: z
      .number()
      .int()
      .min(AUDIT_RETENTION_DAYS_MIN)
      .max(AUDIT_RETENTION_DAYS_MAX),
    userLinkDays: z.number().int().min(USER_LINK_DAYS_MIN).max(USER_LINK_DAYS_MAX),
  })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'Nothing to change' });
export type SettingsUpdateInput = z.infer<typeof SettingsUpdateInputSchema>;
