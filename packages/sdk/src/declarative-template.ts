// Placeholders of a declarative plugin (SDK 1.11): `{settings.apiKey}`, `{file.path}`. There is no
// expression language on purpose: a template is literal text and placeholders, every value is
// put in once, as data, and never read as a template again. Encoding is chosen by where the text
// goes (a url, a query parameter, a header, a JSON value), never by the template.
import type { JsonValue } from '@transcoda/shared';

export const PLACEHOLDER_SCOPES = ['settings', 'node', 'file', 'job', 'response'] as const;
export type PlaceholderScope = (typeof PLACEHOLDER_SCOPES)[number];

/** What `{file.<value>}` names: the file as it is after the write. */
export const FILE_VALUES = [
  'path',
  'name',
  'folder',
  'originalPath',
  'remotePath',
  'remoteFolder',
  'beforeBytes',
  'afterBytes',
] as const;
/** What `{job.<value>}` names. */
export const JOB_VALUES = ['id', 'url', 'workflow', 'outcome', 'problems'] as const;

export interface Placeholder {
  scope: PlaceholderScope;
  /** A field name; for `response`, a dotted path (`data.items.0.id`). */
  key: string;
}
export type TemplatePart = string | Placeholder;

const IDENT = '[A-Za-z][A-Za-z0-9_]{0,63}';
const PLACEHOLDER = new RegExp(
  `^\\{(settings|node|file|job)\\.(${IDENT})\\}|^\\{response\\.((?:${IDENT}|[0-9]{1,6})(?:\\.(?:${IDENT}|[0-9]{1,6})){0,7})\\}`,
);

export class TemplateError extends Error {}

/**
 * Splits a template into literal text and placeholders. Any `{` or `}` that is not part of a
 * plain placeholder is refused: there are no filters, defaults, operators, nesting or escapes.
 */
export function parseTemplate(template: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let literal = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch === '}') {
      throw new TemplateError(`a lone "}" in "${template}": templates have only placeholders`);
    }
    if (ch !== '{') {
      literal += ch;
      i++;
      continue;
    }
    const m = PLACEHOLDER.exec(template.slice(i));
    if (m === null) {
      const end = template.indexOf('}', i);
      const shown = end < 0 ? template.slice(i, i + 40) : template.slice(i, end + 1);
      throw new TemplateError(
        `"${shown}" is not a placeholder: write {settings.<field>}, {node.<field>}, {file.<value>}, {job.<value>} or {response.<field>}, with nothing else between the braces (there are no expressions)`,
      );
    }
    if (literal !== '') parts.push(literal);
    literal = '';
    parts.push(
      m[3] !== undefined
        ? { scope: 'response', key: m[3] }
        : { scope: m[1] as PlaceholderScope, key: m[2] as string },
    );
    i += m[0].length;
  }
  if (literal !== '') parts.push(literal);
  for (const p of parts) {
    if (typeof p === 'string') continue;
    if (p.scope === 'file' && !(FILE_VALUES as readonly string[]).includes(p.key)) {
      throw new TemplateError(`{file.${p.key}} is not a file value (${FILE_VALUES.join(', ')})`);
    }
    if (p.scope === 'job' && !(JOB_VALUES as readonly string[]).includes(p.key)) {
      throw new TemplateError(`{job.${p.key}} is not a job value (${JOB_VALUES.join(', ')})`);
    }
  }
  return parts;
}

/** The placeholders of a template, or of every string inside a JSON template. */
export function placeholdersOf(template: JsonValue): Placeholder[] {
  if (typeof template === 'string') {
    return parseTemplate(template).filter((p): p is Placeholder => typeof p !== 'string');
  }
  if (Array.isArray(template)) return template.flatMap(placeholdersOf);
  if (template !== null && typeof template === 'object') {
    return Object.values(template).flatMap(placeholdersOf);
  }
  return [];
}

export interface TemplateValues {
  settings: Record<string, unknown>;
  node: Record<string, unknown>;
  file: Record<string, unknown>;
  job: Record<string, unknown>;
  /** The parsed response body, where there is one. */
  response?: JsonValue | undefined;
}

/** A dotted path into a JSON value; digits index arrays. Undefined when anything is missing. */
export function fieldAt(root: JsonValue | undefined, path: string): JsonValue | undefined {
  let current: unknown = root;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    if (Array.isArray(current)) {
      if (!/^[0-9]+$/.test(key)) return undefined;
      current = current[Number(key)];
    } else {
      if (!Object.hasOwn(current, key)) return undefined;
      current = (current as Record<string, unknown>)[key];
    }
  }
  return current as JsonValue | undefined;
}

export function valueFor(values: TemplateValues, p: Placeholder): JsonValue | undefined {
  if (p.scope === 'response') return fieldAt(values.response, p.key);
  const scope = values[p.scope];
  return Object.hasOwn(scope, p.key) ? (scope[p.key] as JsonValue | undefined) : undefined;
}

/** A value as text: strings as they are, nothing as '', anything else as its JSON. */
export function asText(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** One pass: each value is encoded and put in as it is, never scanned for placeholders again. */
export function renderText(
  template: string,
  values: TemplateValues,
  encode: (text: string) => string = (t) => t,
): string {
  let out = '';
  for (const part of parseTemplate(template)) {
    out += typeof part === 'string' ? part : encode(asText(valueFor(values, part)));
  }
  return out;
}

/** True when every placeholder of the template has a value that is not empty. */
export function allSet(template: string, values: TemplateValues): boolean {
  return placeholdersOf(template).every((p) => asText(valueFor(values, p)) !== '');
}

/**
 * A JSON template: each string is rendered as text, except a string that is exactly one
 * placeholder, which takes the value itself (a number stays a number, a list a list; nothing is
 * null). Object keys are never templates. The result is sent as JSON, so quoting is the
 * serializer's: a value can never end a string or add a field.
 */
export function renderJson(template: JsonValue, values: TemplateValues): JsonValue {
  if (typeof template === 'string') {
    const parts = parseTemplate(template);
    const only = parts.length === 1 ? parts[0] : undefined;
    if (only !== undefined && typeof only !== 'string') return valueFor(values, only) ?? null;
    return renderText(template, values);
  }
  if (Array.isArray(template)) return template.map((t) => renderJson(t, values));
  if (template !== null && typeof template === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, t] of Object.entries(template)) out[key] = renderJson(t, values);
    return out;
  }
  return template;
}

/** Percent-encodes a value for a url: `/`, `?`, `#` and the rest, so a value stays in one segment. */
export function encodeUrlValue(text: string): string {
  return encodeURIComponent(text);
}

const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

/**
 * Renders a request url. It must start with a url setting (`{settings.url}`), which is put in as
 * the address it is, without trailing slashes; every later placeholder is percent-encoded.
 */
export function renderUrl(template: string, values: TemplateValues): string {
  const parts = parseTemplate(template);
  const [base, ...after] = parts;
  if (base === undefined || typeof base === 'string' || base.scope !== 'settings') {
    throw new TemplateError('a request url must start with a url setting, such as {settings.url}');
  }
  let out = asText(valueFor(values, base));
  while (out.endsWith('/')) out = out.slice(0, -1);
  let rest = '';
  for (const part of after) {
    rest += typeof part === 'string' ? part : encodeUrlValue(asText(valueFor(values, part)));
  }
  // URLs resolve `.` and `..` segments, encoded or not: a value must never climb out of the path.
  const path = rest.split(/[?#]/)[0] ?? '';
  if (path.split('/').some((segment) => DOT_SEGMENT.test(segment))) {
    throw new TemplateError('a value would make a "." or ".." segment of the url path');
  }
  return out + rest;
}

/**
 * Renders a request url that starts with a secret url setting (`{settings.webhook}`). The url is
 * put in exactly as the plugin holds it, never parsed and written again, so the host finds it
 * whole and sends the proxy a token instead (a url written again could differ and would be
 * refused). Only a query may follow: the template's own (`?wait=true`, its values encoded) and
 * then `query`, joined to the url's query when it has one. There is no path to add, so nothing can
 * climb out of the secret path.
 */
export function renderSecretUrl(
  template: string,
  values: TemplateValues,
  query: readonly [string, string][] = [],
): string {
  const [base, ...after] = parseTemplate(template);
  if (base === undefined || typeof base === 'string' || base.scope !== 'settings') {
    throw new TemplateError('a request url must start with a url setting, such as {settings.url}');
  }
  const out = asText(valueFor(values, base));
  let rest = '';
  for (const part of after) {
    rest += typeof part === 'string' ? part : encodeUrlValue(asText(valueFor(values, part)));
  }
  if (rest !== '' && !rest.startsWith('?')) {
    throw new TemplateError('a secret url may be followed only by a query ("?…")');
  }
  if (rest.includes('#')) throw new TemplateError('a request url has no #fragment');
  const params = [rest.slice(1), new URLSearchParams([...query]).toString()].filter(
    (p) => p !== '',
  );
  if (params.length === 0) return out;
  const join = !out.includes('?') ? '?' : out.endsWith('?') || out.endsWith('&') ? '' : '&';
  return `${out}${join}${params.join('&')}`;
}
