// The shape of a declarative plugin document (SDK 1.11; `secretUrl` since 1.12): JSON, checked
// before anything else reads it. Strict objects everywhere, so a misspelt key is an error rather
// than ignored.
import { JsonValueSchema } from '@transcoda/shared';
import { z } from 'zod';

export const DECLARATIVE_FORMAT = 'declarative/1';

const KEY = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]{0,63}$/, 'a setting key is camelCase letters and digits');
const PORT_ID = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'an id is lower-case kebab-case');
const TEMPLATE = z.string().max(4096);
const TEXT = z.string().min(1).max(500);

const base = {
  /** As `.describe()` of a code plugin: the label, then a hint after the first comma. */
  description: z.string().min(1).max(500),
  optional: z.boolean().optional(),
  advanced: z.boolean().optional(),
};

const StringSetting = z.strictObject({
  type: z.literal('string'),
  ...base,
  default: z.string().max(4096).optional(),
  maxLength: z.number().int().min(1).max(65_536).optional(),
});
const NumberSetting = z.strictObject({
  type: z.literal('number'),
  ...base,
  default: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  integer: z.boolean().optional(),
});
const BooleanSetting = z.strictObject({
  type: z.literal('boolean'),
  ...base,
  default: z.boolean().optional(),
});
const EnumSetting = z.strictObject({
  type: z.literal('enum'),
  ...base,
  values: z.array(z.string().min(1).max(200)).min(1).max(50),
  default: z.string().optional(),
});
const UrlSetting = z.strictObject({
  type: z.literal('url'),
  ...base,
  default: z.url().optional(),
});
const SecretSetting = z.strictObject({ type: z.literal('secret'), ...base });
/** A url that is itself a credential (a webhook url with a token in it): see `secretUrl()`. */
const SecretUrlSetting = z.strictObject({ type: z.literal('secretUrl'), ...base });
const PathMappingsSetting = z.strictObject({
  type: z.literal('pathMappings'),
  description: base.description,
  advanced: base.advanced,
});

/** What a node's own settings may be: no secrets, urls or mappings (those are the integration's). */
export const NodeSettingSchema = z.discriminatedUnion('type', [
  StringSetting,
  NumberSetting,
  BooleanSetting,
  EnumSetting,
]);
export const IntegrationSettingSchema = z.discriminatedUnion('type', [
  StringSetting,
  NumberSetting,
  BooleanSetting,
  EnumSetting,
  UrlSetting,
  SecretSetting,
  SecretUrlSetting,
  PathMappingsSetting,
]);
export type NodeSetting = z.infer<typeof NodeSettingSchema>;
export type IntegrationSetting = z.infer<typeof IntegrationSettingSchema>;

const HEADER_NAME = z
  .string()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/, 'a header name is a token')
  .refine(
    (n) => !['host', 'content-length', 'transfer-encoding', 'connection'].includes(n.toLowerCase()),
    'this header is set by Transcoda',
  );

const AuthSchema = z.union([
  z.strictObject({ bearer: TEMPLATE }),
  z.strictObject({ basic: z.strictObject({ username: TEMPLATE, password: TEMPLATE }) }),
  z.strictObject({ header: z.strictObject({ name: HEADER_NAME, value: TEMPLATE }) }),
  z.strictObject({
    query: z.strictObject({ name: z.string().min(1).max(64), value: TEMPLATE }),
  }),
]);

export const RequestSchema = z
  .strictObject({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']),
    url: z.string().min(1).max(2048),
    query: z.record(z.string().min(1).max(64), TEMPLATE).optional(),
    headers: z.record(HEADER_NAME, TEMPLATE).optional(),
    auth: AuthSchema.optional(),
    json: JsonValueSchema.optional(),
    text: TEMPLATE.optional(),
    timeoutMs: z.number().int().min(1000).max(60_000).optional(),
    /** The statuses that count as success; default any 2xx. */
    success: z.array(z.number().int().min(100).max(599)).min(1).max(20).optional(),
  })
  .refine(
    (r) => r.json === undefined || r.text === undefined,
    'a request has json or text, not both',
  );
export type DeclarativeRequest = z.infer<typeof RequestSchema>;

const MigrationSchema = z.strictObject({
  from: z.number().int().min(1),
  to: z.number().int().min(2),
  risk: z.enum(['safe', 'behaviour']),
  note: TEXT,
  /** `{ old: new }`: a setting renamed. */
  rename: z.record(z.string().max(64), KEY).optional(),
  remove: z.array(z.string().max(64)).max(64).optional(),
  /** Values written after renames and removals. */
  set: z.record(KEY, JsonValueSchema).optional(),
});

const OutputMapSchema = z.strictObject({
  /** A dotted path into the JSON answer (`data.found`, `items.0.state`). */
  field: z.string().regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,7}$/, 'a dotted field path'),
  /** The field's value, as text, to the output it takes. */
  cases: z.record(z.string().max(200), PORT_ID),
  /** When no case matches or the field is missing; default the first output. */
  otherwise: PORT_ID.optional(),
});

export const DeclarativeNodeSchema = z.strictObject({
  id: PORT_ID,
  version: z.number().int().min(1).default(1),
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(500),
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/),
  phase: z.enum(['library-manager', 'media-server', 'notify']),
  /** A failure is a problem on the job (true) or a warning (false). */
  required: z.boolean().default(false),
  settings: z.record(KEY, NodeSettingSchema).optional(),
  migrations: z.array(MigrationSchema).max(32).optional(),
  request: RequestSchema,
  /** The step's message when it succeeds. */
  message: TEMPLATE.optional(),
  outputs: z
    .array(z.strictObject({ id: PORT_ID, label: z.string().min(1).max(40) }))
    .min(2)
    .max(8)
    .optional(),
  output: OutputMapSchema.optional(),
});
export type DeclarativeNode = z.infer<typeof DeclarativeNodeSchema>;

export const DeclarativePluginSchema = z.strictObject({
  transcoda: z.literal(DECLARATIVE_FORMAT),
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$/, 'a semver version'),
  sdk: z.string().min(1).max(64),
  icon: z.string().optional(),
  integration: z.strictObject({
    id: PORT_ID.optional(),
    title: z.string().min(1).max(80),
    settings: z.record(KEY, IntegrationSettingSchema),
    test: z.strictObject({
      request: RequestSchema,
      message: TEMPLATE.optional(),
      /** A field of the answer that holds the service's version. */
      version: OutputMapSchema.shape.field.optional(),
    }),
    discovery: z.unknown().optional(),
  }),
  nodes: z.array(DeclarativeNodeSchema).min(1).max(32),
});
export type DeclarativePluginDocument = z.infer<typeof DeclarativePluginSchema>;
