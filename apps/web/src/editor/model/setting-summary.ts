import type { JsonValue } from '@transcoda/shared';
import type { FieldDef, FieldSpec } from './schema-fields.ts';
import { humanise, numberText } from './value-text.ts';

/**
 * A setting's value as the node card's one-line summary (N12), after its label: "Quality (CRF) ·
 * 24". Nested objects, lists of objects and discriminated unions read as a few inner values, so
 * the card says more than "set":
 *
 * - a nested object: its first two telling inner values, then how many more are set
 *   ("media.example, 8080, +1");
 * - a list of objects: the row count, then the first row the same way ("2 · intro, opening");
 * - a discriminated union: the chosen variant, then its first telling value ("url: https://…").
 *
 * The card cuts the whole line to its width with an ellipsis; each inner value is cut here first,
 * so one long URL does not hide the rest.
 */

type JsonObject = { [key: string]: JsonValue };

/** Between the parts of the card's line: the label, the count, the value. */
export const SEP = ' · ';
/** Between the inner values of one object. */
const INNER_SEP = ', ';
/** At most this many inner values of an object; the rest is counted ("+2"). */
const MAX_INNER = 2;
/** An inner value longer than this is cut with "…". */
export const MAX_INNER_CHARS = 24;

function isObject(v: JsonValue | undefined): v is JsonObject {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function cut(text: string): string {
  return text.length > MAX_INNER_CHARS ? `${text.slice(0, MAX_INNER_CHARS - 1)}…` : text;
}

/** Kinds whose value says something on its own; a switch or a secret needs its label. */
const TELLING: ReadonlySet<FieldSpec['kind']> = new Set([
  'text',
  'url',
  'language',
  'enum',
  'number',
  'number-enum',
  'variant',
]);

/** A top-level value as short text, without its label ("not set", "on", "url: https://…"). */
export function valueText(field: FieldDef, value: JsonValue | undefined): string {
  if (value === undefined || value === null) return 'not set';
  const { spec } = field;
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'string') {
    if (spec.kind === 'password') return 'set';
    return spec.kind === 'enum' ? humanise(value) : value;
  }
  if (typeof value === 'number') return numberText(spec, value);
  if (Array.isArray(value) && spec.kind === 'object-list') {
    const first = value[0];
    if (first === undefined) return 'none';
    const row = isObject(first) ? objectText(spec.fields, first) : null;
    return row ? `${value.length}${SEP}${row}` : String(value.length);
  }
  if (isObject(value) && spec.kind === 'group') return objectText(spec.fields, value) ?? 'not set';
  if (isObject(value) && spec.kind === 'variant') return variantText(spec, value);
  return 'set';
}

/** A discriminated union's value: the variant's name, then its first telling value. */
function variantText(spec: Extract<FieldSpec, { kind: 'variant' }>, value: JsonObject): string {
  const tag = value[spec.discriminator];
  const variant = spec.variants.find((v) => v.value === tag);
  if (!variant) return 'set';
  const name = humanise(variant.value);
  const key = innerTexts(variant.fields, value, true)[0];
  return key === undefined ? name : `${name}: ${key}`;
}

/**
 * An object's inner values: telling ones first, in schema order, then the rest; the first two,
 * then "+N" for the others that are set. Null when nothing inside is set.
 */
function objectText(fields: FieldDef[], value: JsonObject): string | null {
  const texts = innerTexts(fields, value, false);
  if (texts.length === 0) return null;
  const shown = texts.slice(0, MAX_INNER);
  const more = texts.length - shown.length;
  return [...shown, ...(more > 0 ? [`+${more}`] : [])].join(INNER_SEP);
}

/** The inner fields' texts, telling first (or telling only), skipping what is not set. */
function innerTexts(fields: FieldDef[], value: JsonObject, tellingOnly: boolean): string[] {
  const telling: string[] = [];
  const rest: string[] = [];
  for (const field of fields) {
    const text = innerText(field, value[field.key] ?? field.default);
    if (text === null) continue;
    (TELLING.has(field.spec.kind) ? telling : rest).push(text);
  }
  return tellingOnly ? telling : [...telling, ...rest];
}

/**
 * One inner value, short: a value as it reads; a switch, a secret, a list or an object with its
 * label ("Verify TLS on", "Token set", "Channels 2"). Null when not set.
 */
function innerText(field: FieldDef, value: JsonValue | undefined): string | null {
  if (value === undefined || value === null || value === '') return null;
  const { spec, label } = field;
  if (typeof value === 'boolean') return cut(`${label} ${value ? 'on' : 'off'}`);
  if (spec.kind === 'password') return cut(`${label} set`);
  if (typeof value === 'string') return cut(spec.kind === 'enum' ? humanise(value) : value);
  if (typeof value === 'number') return cut(numberText(spec, value));
  if (Array.isArray(value)) return value.length === 0 ? null : cut(`${label} ${value.length}`);
  if (spec.kind === 'variant') return cut(variantText(spec, value));
  return cut(`${label} set`);
}
