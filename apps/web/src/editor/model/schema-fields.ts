import type { NodeInfo } from '@transcoda/contract';
import type { JsonValue } from '@transcoda/shared';
import type { CodecMedia } from '../../lib/codecs.ts';

/**
 * JSON Schema → inspector fields. The input is zod 4's `toJSONSchema` output of a `z.object`
 * (`{ type: 'object', properties, required? }`). The server stays the validation authority: the
 * client only coerces input types and checks `minimum`/`maximum`, `enum` and `required`. Any
 * shape outside the small fixed table becomes a raw JSON field, so every node stays editable.
 * Nested objects, lists of objects and discriminated unions hold fields of their own, read by the
 * same table (keys relative to the setting: `port` inside `server`).
 */

export type FieldSpec =
  | { kind: 'boolean'; help?: string }
  | { kind: 'path-mappings' }
  | {
      kind: 'number';
      integer: boolean;
      min?: number;
      max?: number;
      slider: boolean;
      /**
       * A fraction's step (integers always step 1): 1 for a percent, a hundredth of a slider's
       * range otherwise; absent means any value. Typed and slid values snap to it.
       */
      step?: number;
    }
  | { kind: 'enum'; options: string[]; control: 'segmented' | 'select' }
  /** A union of number literals (`z.union([z.literal(24), z.literal(30)])`, `z.literal([24, 30])`). */
  | { kind: 'number-enum'; options: number[]; control: 'segmented' | 'select' }
  | { kind: 'url' }
  | { kind: 'password' }
  | { kind: 'language' }
  | { kind: 'languages' }
  | { kind: 'enum-list'; options: string[] }
  | { kind: 'string-list' }
  /** A list of numbers, typed as chips; `min`/`max` bound each entry. */
  | { kind: 'number-list'; integer: boolean; min?: number; max?: number }
  /** A nested object: its properties as a group of fields. */
  | { kind: 'group'; fields: FieldDef[] }
  /** A list of objects: one row of fields per entry, like the path-mapping rows. */
  | { kind: 'object-list'; fields: FieldDef[] }
  /**
   * A discriminated union: `discriminator` picks the variant (a choice of its `value`s), and the
   * chosen variant's other properties are its `fields`.
   */
  | { kind: 'variant'; discriminator: string; variants: Variant[] }
  /** A list of ffmpeg codec ids, picked from the grouped codec table (`x-transcoda` marker). */
  | { kind: 'codec-list'; media: CodecMedia }
  | { kind: 'text'; inputMode?: 'url' }
  | { kind: 'raw' };

export type FieldKind = FieldSpec['kind'];

export interface Variant {
  value: string;
  fields: FieldDef[];
}

export interface FieldDef {
  key: string;
  label: string;
  unit: string | null;
  /** The rest of a long description, after its first "; " or " — " (shown under the label). */
  hint?: string;
  required: boolean;
  default: JsonValue | undefined;
  spec: FieldSpec;
  schema: JsonValue;
  /**
   * Shown only while each named setting has this value, or one of these values
   * (`x-transcoda-show-when`): Encode video's quality in quality mode, its target bitrate in
   * bitrate mode, its upscale method while Upscale to is any box. See `fieldShown`.
   */
  showWhen?: Record<string, ShowWhenValue | ShowWhenValue[]>;
  /** The schema allows `null` (`.nullable()`). */
  nullable?: true;
  /** Under the form's closed "Advanced" (`x-transcoda-advanced: true`, set with `.meta()`). */
  advanced?: true;
  /**
   * Enum options that need something the server may lack (`x-transcoda-option-needs`), as option
   * → need: Encode video's shader upscale methods need `vulkan`. See `fields/option-needs.ts`.
   */
  optionNeeds?: Record<string, string>;
}

/**
 * Required and nullable: emptying the control, or "Set to none", stores `null` (a required key
 * cannot be removed, and `null` is a value it accepts).
 */
export function nullOnClear(def: FieldDef): boolean {
  return def.required && def.nullable === true;
}

/** A value `x-transcoda-show-when` can wait for: a string, number or boolean setting. */
type ShowWhenValue = string | number | boolean;

const SHOW_WHEN = 'x-transcoda-show-when';
const ADVANCED = 'x-transcoda-advanced';
const OPTION_NEEDS = 'x-transcoda-option-needs';

/** A property's `x-transcoda-option-needs`: option → need, string values only. */
function optionNeedsOf(schema: JsonValue): Record<string, string> | undefined {
  const needs = isObject(schema) ? schema[OPTION_NEEDS] : undefined;
  if (!isObject(needs)) return undefined;
  const entries = Object.entries(needs).filter(
    (e): e is [string, string] => typeof e[1] === 'string',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const isShowWhenValue = (v: JsonValue | undefined): v is ShowWhenValue =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/**
 * A property's `x-transcoda-show-when`: setting key → value, or a non-empty list of values (any
 * of them); other kinds of value, and lists holding any, are ignored.
 */
function showWhenOf(
  schema: JsonValue,
): Record<string, ShowWhenValue | ShowWhenValue[]> | undefined {
  const when = isObject(schema) ? schema[SHOW_WHEN] : undefined;
  if (!isObject(when)) return undefined;
  const entries = Object.entries(when).filter(
    (e): e is [string, ShowWhenValue | ShowWhenValue[]] =>
      isShowWhenValue(e[1]) ||
      (Array.isArray(e[1]) && e[1].length > 0 && e[1].every(isShowWhenValue)),
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * Whether the inspector and the card show `def` for these settings: every setting its `showWhen`
 * names has the given value, or one of the listed values (an unset one counts as its schema
 * default). A hidden field keeps its stored value; the engine ignores it in the other mode.
 */
export function fieldShown(
  def: FieldDef,
  settings: Readonly<Record<string, JsonValue | undefined>>,
  fields: readonly FieldDef[],
): boolean {
  if (!def.showWhen) return true;
  return Object.entries(def.showWhen).every(([key, wanted]) => {
    const value = settings[key] ?? fields.find((f) => f.key === key)?.default;
    return Array.isArray(wanted) ? wanted.some((w) => w === value) : value === wanted;
  });
}

/** `LanguageCodeSchema`'s regex, matched textually against a schema's `pattern`. */
export const LANGUAGE_PATTERN = '^([a-z]{2,3}|unknown)$';

/**
 * Webhook URLs are write-only in the workflow API (server `rpc/redact.ts`): a read shows a notify
 * node's `url` (and a URL-valued Run-node override) as `scheme://host/…`, or "an invalid URL" for
 * one that does not parse. Saving that exact value back for the same node keeps the stored URL;
 * anywhere else (a new node) it would be stored as typed, so it must never travel as a new value.
 */
const REDACTED_URL = /^[a-z][a-z0-9+.-]*:\/\/[^/\s]*\/…$/i;
const REDACTED_INVALID_URL = 'an invalid URL';

export function isRedactedUrl(value: JsonValue | undefined): value is string {
  return typeof value === 'string' && (REDACTED_URL.test(value) || value === REDACTED_INVALID_URL);
}

/** Enums up to this size are a segmented control (and may sit on the node); larger ones a select. */
const SEGMENTED_MAX = 5;
/** Bounded numbers get a slider when the range is at most this wide. */
const SLIDER_MAX_RANGE = 100;

type JsonObject = { [key: string]: JsonValue };

function isObject(v: JsonValue | undefined): v is JsonObject {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function stringArray(v: JsonValue | undefined): string[] | null {
  return Array.isArray(v) && v.every((x): x is string => typeof x === 'string') ? v : null;
}

const RAW: FieldSpec = { kind: 'raw' };

function numberArray(v: JsonValue | undefined): number[] | null {
  return Array.isArray(v) && v.every((x): x is number => typeof x === 'number') ? v : null;
}

/** Number choices: a segmented control up to `SEGMENTED_MAX`, else a select. */
function numberEnum(options: number[]): FieldSpec {
  if (options.length === 0) return RAW;
  return {
    kind: 'number-enum',
    options,
    control: options.length <= SEGMENTED_MAX ? 'segmented' : 'select',
  };
}

function stringSpec(s: JsonObject): FieldSpec {
  if (s.enum !== undefined) {
    const options = stringArray(s.enum);
    if (!options || options.length === 0) return RAW;
    return {
      kind: 'enum',
      options,
      control: options.length <= SEGMENTED_MAX ? 'segmented' : 'select',
    };
  }
  if (s.format === 'uri') return { kind: 'url' };
  if (s.format === 'password') return { kind: 'password' };
  if (s.pattern === LANGUAGE_PATTERN) return { kind: 'language' };
  return { kind: 'text' };
}

function numberSpec(s: JsonObject): FieldSpec {
  if (s.enum !== undefined) {
    const options = numberArray(s.enum);
    return options ? numberEnum(options) : RAW;
  }
  const min = typeof s.minimum === 'number' ? s.minimum : undefined;
  const max = typeof s.maximum === 'number' ? s.maximum : undefined;
  const integer = s.type === 'integer';
  const slider = min !== undefined && max !== undefined && max - min <= SLIDER_MAX_RANGE;
  // A slider over "any" fractions lands on values like 11.581583: it moves in hundredths of
  // its range instead (a 0–100 range in whole steps).
  const step =
    !integer && slider && min !== undefined && max !== undefined && max > min
      ? (max - min) / SLIDER_STEPS
      : undefined;
  return {
    kind: 'number',
    integer,
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    slider,
    ...(step === undefined ? {} : { step }),
  };
}

/** The steps across a fractional slider's range. */
const SLIDER_STEPS = 100;

/** The number input's and slider's `step`: 1 for integers, the spec's step, else any. */
export function numberStep(spec: { integer: boolean; step?: number }): number | 'any' {
  return spec.integer ? 1 : (spec.step ?? 'any');
}

/** `n` on the spec's step (integers truncate as typed; a fraction rounds to its step). */
export function snapNumber(spec: { integer: boolean; step?: number }, n: number): number {
  if (spec.integer) return Math.trunc(n);
  if (spec.step === undefined) return n;
  const decimals = Math.max(0, Math.ceil(-Math.log10(spec.step)));
  return Number((Math.round(n / spec.step) * spec.step).toFixed(decimals));
}

function arraySpec(s: JsonObject): FieldSpec {
  const items = s.items;
  if (!isObject(items) || hasComposition(items)) return RAW;
  if ((items.type === 'number' || items.type === 'integer') && items.enum === undefined) {
    const item = numberSpec(items);
    if (item.kind !== 'number') return RAW;
    return {
      kind: 'number-list',
      integer: item.integer,
      ...(item.min === undefined ? {} : { min: item.min }),
      ...(item.max === undefined ? {} : { max: item.max }),
    };
  }
  if (items.type === 'object') {
    const fields = fieldsFor(items);
    return fields.length > 0 ? { kind: 'object-list', fields } : RAW;
  }
  if (items.type !== 'string') return RAW;
  const item = stringSpec(items);
  if (item.kind === 'language') return { kind: 'languages' };
  if (item.kind === 'enum') return { kind: 'enum-list', options: item.options };
  if (item.kind === 'text') return { kind: 'string-list' };
  return RAW;
}

const isNullSchema = (s: JsonValue) => isObject(s) && s.type === 'null';
const isStringConst = (s: JsonValue): s is JsonObject & { const: string } =>
  isObject(s) && s.type === 'string' && typeof s.const === 'string';
const isNumberConst = (s: JsonValue): s is JsonObject & { const: number } =>
  isObject(s) && (s.type === 'number' || s.type === 'integer') && typeof s.const === 'number';

/** The schema accepts `null`: `type: [T, 'null']`, or an `anyOf` with a `{ type: 'null' }`. */
function allowsNull(s: JsonValue): boolean {
  if (!isObject(s)) return false;
  if (Array.isArray(s.type)) return s.type.includes('null');
  return Array.isArray(s.anyOf) && s.anyOf.some(isNullSchema);
}

/**
 * The schema with zod's wrappers taken off, so it reads like a plain property: a nullable one
 * (`type: [T, 'null']`, or `anyOf` with a `{ type: 'null' }` member) as its non-null type, and a
 * union of string literals as an enum. The outer schema's own keys (`description`, `default`,
 * markers) are kept. Any other schema comes back as it is.
 */
function plainSchema(s: JsonObject): JsonObject {
  if (Array.isArray(s.type)) {
    const types = s.type.filter((t) => t !== 'null');
    const only = types[0];
    return types.length === 1 && s.type.length === 2 && typeof only === 'string'
      ? { ...s, type: only }
      : s;
  }
  if (!Array.isArray(s.anyOf) || s.oneOf !== undefined || s.allOf !== undefined) return s;
  const { anyOf, ...outer } = s;
  const members = anyOf.filter((m) => !isNullSchema(m));
  const only = members[0];
  if (members.length === 1 && isObject(only) && members.length < anyOf.length) {
    // The non-null member may be a union itself (a nullable union of literals).
    return plainSchema({ ...only, ...outer });
  }
  if (members.length > 1 && members.every(isStringConst)) {
    return { ...outer, type: 'string', enum: members.map((m) => m.const) };
  }
  if (members.length > 1 && members.every(isNumberConst)) {
    return { ...outer, type: 'number', enum: members.map((m) => m.const) };
  }
  return s;
}

/**
 * A union of objects that all hold one property as a distinct string literal (zod's
 * `discriminatedUnion`, a `oneOf`; or a plain `z.union` of such objects, an `anyOf`): that
 * property picks the variant. Null when the union has no such property.
 */
function variantSpec(s: JsonObject): FieldSpec | null {
  const members = Array.isArray(s.oneOf) ? s.oneOf : Array.isArray(s.anyOf) ? s.anyOf : null;
  if (!members || members.length < 2 || s.allOf !== undefined) return null;
  const objects = members.filter(
    (m): m is JsonObject & { properties: JsonObject } =>
      isObject(m) && m.type === 'object' && isObject(m.properties) && !hasComposition(m),
  );
  const first = objects[0];
  if (objects.length !== members.length || !first) return null;
  for (const key of Object.keys(first.properties)) {
    const values = objects.map((m) => {
      const p = m.properties[key];
      return p !== undefined && isStringConst(p) ? p.const : null;
    });
    if (values.some((v) => v === null) || new Set(values).size !== values.length) continue;
    return {
      kind: 'variant',
      discriminator: key,
      variants: objects.map((m, i) => ({
        value: values[i] as string,
        fields: fieldsFor(m).filter((f) => f.key !== key),
      })),
    };
  }
  return null;
}

function hasComposition(s: JsonObject): boolean {
  return (
    s.oneOf !== undefined || s.anyOf !== undefined || s.allOf !== undefined || s.$ref !== undefined
  );
}

function transcodaSpec(marker: JsonValue | undefined): FieldSpec | null {
  switch (marker) {
    case 'secret':
      return { kind: 'password' };
    case 'url':
      return { kind: 'text', inputMode: 'url' };
    case 'path-mappings':
      return { kind: 'path-mappings' };
    case 'video-codecs':
      return { kind: 'codec-list', media: 'video' };
    case 'audio-codecs':
      return { kind: 'codec-list', media: 'audio' };
    case 'insecure-tls':
      return { kind: 'boolean', help: 'Accept self-signed certificates for this service' };
    default:
      return null;
  }
}

/** The field spec for one property schema; anything outside the table is `raw`. */
export function specFor(property: JsonValue): FieldSpec {
  if (isObject(property)) {
    // A plugin's settings: the SDK helpers mark their fields (`secret()`, `url()`, ...).
    const marked = transcodaSpec(property['x-transcoda']);
    if (marked) return marked;
  }
  if (!isObject(property)) return RAW;
  const plain = plainSchema(property);
  const variant = variantSpec(plain);
  if (variant) return variant;
  if (hasComposition(plain)) return RAW;
  switch (plain.type) {
    case 'boolean':
      // A core node's switch may say what it does (`.meta({ help })`: Render's Quality check).
      return typeof plain.help === 'string'
        ? { kind: 'boolean', help: plain.help }
        : { kind: 'boolean' };
    case 'number':
    case 'integer':
      return numberSpec(plain);
    case 'string':
      return stringSpec(plain);
    case 'array':
      return arraySpec(plain);
    case 'object': {
      // A record (`z.record`) has no fixed properties: it stays raw JSON.
      const fields = isObject(plain.properties) ? fieldsFor(plain) : [];
      return fields.length > 0 ? { kind: 'group', fields } : RAW;
    }
    default:
      return RAW;
  }
}

/** "minSavingPercent" → "Min saving percent". */
function sentenceCase(key: string): string {
  const words = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Bitrate (kbps)" → { label: "Bitrate", unit: "kbps" }. */
function splitUnit(text: string): { label: string; unit: string | null } {
  const m = /^(.*\S)\s*\(([^()]+)\)$/.exec(text);
  return m?.[1] && m[2] ? { label: m[1], unit: m[2] } : { label: text, unit: null };
}

/** Index of `sep` in `text` at parenthesis depth 0, or -1. */
function topLevelIndexOf(text: string, sep: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (depth === 0 && text.startsWith(sep, i)) return i;
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && depth > 0) depth--;
  }
  return -1;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * "Recycle folder for the original; unset means the library default" → label "Recycle folder
 * for the original", hint "Unset means the library default". Splits at the first "; " or " — "
 * outside parentheses. A trailing parenthetical that reads as a sentence (it contains "; " or
 * ": ") is a hint too, not a unit: "Subtitle conversion ('keep': …; 'drop': …)".
 */
function splitHint(text: string): { head: string; hint?: string } {
  const at = [topLevelIndexOf(text, '; '), topLevelIndexOf(text, ' — ')].filter((i) => i > 0);
  if (at.length === 0) {
    const m = /^(.*\S)\s*\(([^()]+)\)$/.exec(text);
    if (m?.[1] && m[2] && /[;:] /.test(m[2])) return { head: m[1], hint: capitalise(m[2].trim()) };
    return { head: text };
  }
  const i = Math.min(...at);
  const sep = text.startsWith('; ', i) ? 2 : 3;
  const rest = text.slice(i + sep).trim();
  if (rest === '') return { head: text.slice(0, i) };
  return { head: text.slice(0, i), hint: capitalise(rest) };
}

/** One field per top-level property, in schema order; a non-object schema has none. */
export function fieldsFor(settingsSchema: JsonValue): FieldDef[] {
  if (!isObject(settingsSchema) || !isObject(settingsSchema.properties)) return [];
  const required = new Set(stringArray(settingsSchema.required) ?? []);
  return Object.entries(settingsSchema.properties).map(([key, schema]) => {
    const description =
      isObject(schema) && typeof schema.description === 'string' && schema.description.trim()
        ? schema.description.trim()
        : sentenceCase(key);
    const { head, hint } = splitHint(description);
    const named = splitUnit(head);
    const spec = specFor(schema);
    const showWhen = showWhenOf(schema);
    const optionNeeds = optionNeedsOf(schema);
    return {
      key,
      ...(showWhen === undefined ? {} : { showWhen }),
      ...(optionNeeds === undefined ? {} : { optionNeeds }),
      ...(allowsNull(schema) ? { nullable: true as const } : {}),
      ...(isObject(schema) && schema[ADVANCED] === true ? { advanced: true as const } : {}),
      ...named,
      ...(hint === undefined ? {} : { hint }),
      required: required.has(key),
      default: isObject(schema) ? schema.default : undefined,
      // A percent is whole percent (the size gate's "Saved at least (%)").
      spec:
        spec.kind === 'number' && !spec.integer && named.unit === '%' ? { ...spec, step: 1 } : spec,
      schema,
    };
  });
}

/** The top-level `default` of each property (copied), used as a new node's settings. */
export function defaultSettings(settingsSchema: JsonValue): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  if (!isObject(settingsSchema) || !isObject(settingsSchema.properties)) return out;
  for (const [key, prop] of Object.entries(settingsSchema.properties)) {
    if (isObject(prop) && prop.default !== undefined) out[key] = structuredClone(prop.default);
  }
  return out;
}

/** The defaults of these fields (copied): a new row of a list, a newly picked variant. */
export function defaultsOf(fields: readonly FieldDef[]): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const f of fields) if (f.default !== undefined) out[f.key] = structuredClone(f.default);
  return out;
}

/** Input text → the field's value type; empty or unparseable input is `undefined` (not set). */
export function coerce(spec: FieldSpec, raw: string): JsonValue | undefined {
  if (raw.trim() === '') return undefined;
  if (spec.kind === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) return undefined;
    return snapNumber(spec, n);
  }
  if (spec.kind === 'boolean') {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return undefined;
  }
  return raw;
}

const oneOf = (options: string[]) => `Must be one of: ${options.join(', ')}`;

/**
 * The client-side message for a value: what JSON Schema states plainly (required, bounds, enum).
 * Shown live until the server's own issue for the same setting replaces it.
 */
export function clientIssue(def: FieldDef, value: JsonValue | undefined): string | null {
  if (value === undefined) return def.required ? 'Required' : null;
  const { spec } = def;
  if (spec.kind === 'number' && typeof value === 'number') {
    if (spec.min !== undefined && value < spec.min) return `Must be at least ${spec.min}`;
    if (spec.max !== undefined && value > spec.max) return `Must be at most ${spec.max}`;
  }
  if (spec.kind === 'enum' && typeof value === 'string' && !spec.options.includes(value)) {
    return oneOf(spec.options);
  }
  if (spec.kind === 'number-enum' && typeof value === 'number' && !spec.options.includes(value)) {
    return oneOf(spec.options.map(String));
  }
  if (spec.kind === 'number-list' && Array.isArray(value)) {
    for (const n of value) {
      if (typeof n !== 'number') continue;
      if (spec.min !== undefined && n < spec.min) return `Each must be at least ${spec.min}`;
      if (spec.max !== undefined && n > spec.max) return `Each must be at most ${spec.max}`;
    }
  }
  if (
    spec.kind === 'enum-list' &&
    Array.isArray(value) &&
    value.some((v) => typeof v !== 'string' || !spec.options.includes(v))
  ) {
    return oneOf(spec.options);
  }
  return null;
}

/** Kinds whose control shows its own inner fields, each with its own message. */
export function holdsFields(spec: FieldSpec): boolean {
  return spec.kind === 'group' || spec.kind === 'object-list' || spec.kind === 'variant';
}

/** The inner field a path inside a field of this spec names (`port`, `0.from`), and the rest. */
function innerField(spec: FieldSpec, path: string[]): { def: FieldDef; rest: string[] } | null {
  let key: string | undefined;
  let rest: string[];
  let fields: FieldDef[];
  if (spec.kind === 'object-list') {
    const [index, k, ...more] = path;
    if (index === undefined || !/^\d+$/.test(index)) return null;
    [key, rest, fields] = [k, more, spec.fields];
  } else if (spec.kind === 'group' || spec.kind === 'variant') {
    const [k, ...more] = path;
    fields = spec.kind === 'group' ? spec.fields : spec.variants.flatMap((v) => v.fields);
    [key, rest] = [k, more];
  } else return null;
  const def = fields.find((f) => f.key === key);
  return def ? { def, rest } : null;
}

/** Whether an inner field shows the message for this path inside a field of this spec. */
function placeable(spec: FieldSpec, path: string[]): boolean {
  const inner = innerField(spec, path);
  if (!inner) return false;
  return (
    inner.rest.length === 0 || !holdsFields(inner.def.spec) || placeable(inner.def.spec, inner.rest)
  );
}

/**
 * The messages one field shows, out of messages by setting path (first per path wins): its own,
 * for the frame, and for a field with inner fields (`holdsFields`) those for paths inside it,
 * keyed relative to it (`server.port` → `port`, `renames.1.from` → `1.from`). A path inside it
 * that no inner field shows (a variant's discriminator, a whole row) goes to the frame, so no
 * message is lost; a field without inner fields shows the first message of any path inside it.
 */
export function issuesFor(
  def: Pick<FieldDef, 'key' | 'spec'>,
  messages: Iterable<readonly [path: string, message: string]>,
): { issue: string | null; inner: Map<string, string> } {
  let own: string | null = null;
  let stray: string | null = null;
  const inner = new Map<string, string>();
  const prefix = `${def.key}.`;
  for (const [path, message] of messages) {
    if (path === def.key) own ??= message;
    else if (path.startsWith(prefix)) {
      const rel = path.slice(prefix.length);
      if (holdsFields(def.spec) && placeable(def.spec, rel.split('.'))) {
        if (!inner.has(rel)) inner.set(rel, message);
      } else stray ??= message;
    }
  }
  return { issue: own ?? stray, inner };
}

/**
 * Settings the inspector keeps under a closed "Advanced", by node type: tuning most workflows
 * leave at its default. Presentation only: the values, defaults and checks are the same, a field
 * with a message opens Advanced, and the card shows nothing different.
 */
const ADVANCED_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  'core:encode-video': ['encoder', 'preset', 'neverIncreaseBitrate'],
  'core:encode-audio': [
    'neverIncreaseBitrate',
    'updateTitles',
    'whenUnsupported',
    'truePeak',
    'loudnessRange',
    'normalizedTitle',
  ],
  'core:remux': ['subtitleConversion'],
  'core:embed-sidecar-subtitles': ['afterEmbed', 'skipExisting'],
  'core:extract-subtitles': ['imageSubtitles', 'ifExists'],
  'core:notify-webhook': ['method'],
};

/** Whether the inspector shows this setting of this node type under "Advanced". */
export function isAdvancedSetting(nodeType: string, key: string): boolean {
  return ADVANCED_SETTINGS[nodeType]?.includes(key) ?? false;
}

/**
 * A plugin integration's settings under "Advanced": path mappings and "allow insecure TLS" (the
 * SDK's `pathMappings()` and `insecureTls()` markers), set once for an unusual setup, and any
 * setting marked `x-transcoda-advanced`.
 */
export function isAdvancedPluginSetting(def: FieldDef): boolean {
  const marker = isObject(def.schema) ? def.schema['x-transcoda'] : undefined;
  return marker === 'path-mappings' || marker === 'insecure-tls' || def.advanced === true;
}

/**
 * Whether a field holds something other than its default (an unset field never does): what an
 * "Advanced" section counts as changed while it is closed.
 */
export function differsFromDefault(def: FieldDef, value: JsonValue | undefined): boolean {
  if (value === undefined) return false;
  return !jsonEquals(value, def.default ?? null);
}

/** Deep equality of two JSON values (object key order ignored). */
export function jsonEquals(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => jsonEquals(v, b[i]))
    );
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && jsonEquals(a[k], b[k]))
  );
}

/** The Library trigger's `libraryId`: a select of libraries on the card and in the inspector. */
export function isLibraryField(def: NodeInfo, field: FieldDef): boolean {
  return ON_NODE_PICKS.some(
    (p) =>
      p.control === 'library' &&
      p.type === def.type &&
      p.key === field.key &&
      p.kind === field.spec.kind,
  );
}

export type OnNodeControl = 'number' | 'select' | 'library' | 'first-language' | 'summary';

/**
 * The picks that are not a plain enum, by node type and setting key (N12): Library on the Library
 * trigger (a select of the existing libraries) and Default audio on Set default track (a select
 * for the first entry of its ordered language list). Keep languages and Reorder tracks hold the
 * same kind of list and stay chips; the inspector keeps every field either way.
 */
const ON_NODE_PICKS: ReadonlyArray<{
  type: string;
  key: string;
  kind: FieldKind;
  control: OnNodeControl;
}> = [
  { type: 'core:input-library', key: 'libraryId', kind: 'text', control: 'library' },
  {
    type: 'core:set-default-track',
    key: 'audioLanguages',
    kind: 'languages',
    control: 'first-language',
  },
];

/**
 * The node's `onNodeSettings`, each with the control its schema allows on the card (N12): a
 * number with both bounds, an enum of at most five values, or one of the named picks above;
 * everything else is a summary.
 */
export function onNodeControlKeys(def: NodeInfo): Array<{ key: string; control: OnNodeControl }> {
  const properties = isObject(def.settingsSchema) ? def.settingsSchema.properties : undefined;
  return def.onNodeSettings.map((key) => {
    const spec = specFor(isObject(properties) ? (properties[key] ?? null) : null);
    if (spec.kind === 'number' && spec.min !== undefined && spec.max !== undefined) {
      return { key, control: 'number' };
    }
    if (spec.kind === 'enum' && spec.control === 'segmented') return { key, control: 'select' };
    const pick = ON_NODE_PICKS.find((p) => p.type === def.type && p.key === key);
    if (pick && pick.kind === spec.kind) return { key, control: pick.control };
    return { key, control: 'summary' };
  });
}
