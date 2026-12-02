import type { JsonValue } from '../json.ts';

/**
 * A Script node's values (`// @value <id> <type> [label]`, docs/script-node.md): data the script
 * computes for later nodes. Each value is a `data:*` output of the node, so later nodes read it
 * the way they read a data node's value. The server checks every answer against the declared
 * types (`checkScriptValues`); a value that does not check sends the file out by Error. Values are
 * data: nothing reads them as code.
 */

/** The value types a header may declare; a choice is written as its options, `low|high`. */
export const SCRIPT_VALUE_TYPES = ['text', 'number', 'boolean', 'language', 'choice'] as const;
export type ScriptValueType = (typeof SCRIPT_VALUE_TYPES)[number];

export interface ScriptValue {
  id: string;
  type: ScriptValueType;
  /** A choice's options, in the order declared; [] for the other types. */
  options: string[];
  /** Declared with a trailing `?`: the script may leave it out or return null. */
  nullable: boolean;
  label: string;
}

/** Characters of a text value. */
export const SCRIPT_VALUE_TEXT_MAX = 1_000;
/** Options of a choice, and characters of each. */
const MAX_OPTIONS = 16;
const OPTION_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** An ISO 639 code as the language inputs take it (nodes/core/common.ts LanguageCodeSchema). */
const LANGUAGE_PATTERN = /^([a-z]{2,3}|unknown)$/;

/**
 * The port type of a value: the type a later node's data input must have to take it. A language
 * is `data:language`, so it feeds the language inputs core nodes have (Keep audio's original
 * language); a choice is text.
 */
export function scriptValuePortType(value: Pick<ScriptValue, 'type'>): `data:${string}` {
  return value.type === 'choice' ? 'data:text' : `data:${value.type}`;
}

/** A value's type as the header writes it and the editor shows it: `number?`, `low|high`. */
export function scriptValueTypeText(value: ScriptValue): string {
  const base = value.type === 'choice' ? value.options.join('|') : value.type;
  return value.nullable ? `${base}?` : base;
}

/**
 * Reads the type word of a `@value` line: a type name or a choice's options, either with a
 * trailing `?` for a value that may be null. A string is what is wrong with it.
 */
export function parseScriptValueType(
  word: string,
): Pick<ScriptValue, 'type' | 'options' | 'nullable'> | string {
  const nullable = word.endsWith('?');
  const name = nullable ? word.slice(0, -1) : word;
  if (name.includes('|')) {
    const options = name.split('|');
    if (options.length > MAX_OPTIONS) return `a choice takes at most ${MAX_OPTIONS} options`;
    const bad = options.find((o) => !OPTION_PATTERN.test(o));
    if (bad !== undefined) {
      return `a choice's options are lower-case letters, digits, _ and -, got "${bad}"`;
    }
    if (new Set(options).size !== options.length) return 'a choice names an option twice';
    return { type: 'choice', options, nullable };
  }
  if ((SCRIPT_VALUE_TYPES as readonly string[]).includes(name) && name !== 'choice') {
    return { type: name as ScriptValueType, options: [], nullable };
  }
  return 'needs a type: text, number, boolean, language, or options such as low|high';
}

const describe = (v: JsonValue | undefined): string => {
  if (v === undefined) return 'nothing';
  if (v === null) return 'null';
  if (typeof v === 'string') return JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v);
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'object') return 'an object';
  return String(v);
};

type Checked = { ok: true; value: JsonValue } | { ok: false; message: string };
const ok = (value: JsonValue): Checked => ({ ok: true, value });
const bad = (message: string): Checked => ({ ok: false, message });

/** One value checked against its declaration. */
function checkOne(value: ScriptValue, v: JsonValue | undefined): Checked {
  if (v === undefined || v === null) {
    return value.nullable
      ? ok(null)
      : bad(`value ${value.id} is missing (declare its type with a trailing ? if it may be)`);
  }
  const got = describe(v);
  switch (value.type) {
    case 'number':
      return typeof v === 'number' && Number.isFinite(v)
        ? ok(v)
        : bad(`value ${value.id} must be a number, got ${got}`);
    case 'boolean':
      return typeof v === 'boolean'
        ? ok(v)
        : bad(`value ${value.id} must be true or false, got ${got}`);
    case 'language':
      return typeof v === 'string' && LANGUAGE_PATTERN.test(v)
        ? ok(v)
        : bad(`value ${value.id} must be a language code such as eng, got ${got}`);
    case 'choice':
      return typeof v === 'string' && value.options.includes(v)
        ? ok(v)
        : bad(`value ${value.id} must be one of ${value.options.join(', ')}, got ${got}`);
    case 'text':
      if (typeof v !== 'string') return bad(`value ${value.id} must be text, got ${got}`);
      return v.length <= SCRIPT_VALUE_TEXT_MAX
        ? ok(v)
        : bad(
            `value ${value.id} must be at most ${SCRIPT_VALUE_TEXT_MAX} characters, got ${v.length}`,
          );
  }
}

/**
 * The values a script returned, checked against the header: every declared value of its type (a
 * nullable one may be missing: null), and nothing it does not declare. The values come back in
 * the declared order, or the first problem as one sentence.
 */
export function checkScriptValues(
  declared: readonly ScriptValue[],
  returned: Record<string, JsonValue> | null,
): { ok: true; values: Record<string, JsonValue> } | { ok: false; message: string } {
  const got = returned ?? {};
  const known = new Set(declared.map((v) => v.id));
  const extra = Object.keys(got).find((k) => !known.has(k));
  if (extra !== undefined) {
    const ids = declared.map((v) => v.id).join(', ') || 'none';
    return {
      ok: false,
      message: `the script returned a value "${extra.slice(0, 40)}" it does not declare (${ids})`,
    };
  }
  const values: Record<string, JsonValue> = {};
  for (const value of declared) {
    const checked = checkOne(value, Object.hasOwn(got, value.id) ? got[value.id] : undefined);
    if (!checked.ok) return checked;
    values[value.id] = checked.value;
  }
  return { ok: true, values };
}
