import { type JsonValue, SECRET_PLACEHOLDER } from '@transcoda/shared';

const MIN_SECRET_CHARS = 4;

export type SecretEncoding = 'raw' | 'url' | 'form' | 'b64' | 'b64url';

/**
 * The forms a secret is looked for in: itself, url-encoded, form-urlencoded (what URLSearchParams
 * writes: space as +, and !'()~* percent-encoded), base64 and base64url.
 */
export function secretForms(secret: string): Array<{ form: string; enc: SecretEncoding }> {
  const bytes = Buffer.from(secret);
  return [
    { form: secret, enc: 'raw' },
    { form: encodeURIComponent(secret), enc: 'url' },
    { form: new URLSearchParams([['', secret]]).toString().slice(1), enc: 'form' },
    { form: bytes.toString('base64'), enc: 'b64' },
    { form: bytes.toString('base64url'), enc: 'b64url' },
  ];
}

/**
 * The base64 characters of a secret that do not depend on what precedes or follows it, at each of
 * the three byte alignments (`user:<secret>` in a Basic auth header is aligned differently from
 * the secret alone).
 */
function base64Fragments(secret: string): string[] {
  const out: string[] = [];
  const start = [0, 2, 3];
  for (const k of [0, 1, 2] as const) {
    const encoded = Buffer.from(`${'\0'.repeat(k)}${secret}`)
      .toString('base64')
      .replace(/=+$/, '');
    const partialTail = (k + Buffer.byteLength(secret)) % 3 === 0 ? 0 : 1;
    const fragment = encoded.slice(start[k], encoded.length - partialTail);
    out.push(fragment, fragment.replaceAll('+', '-').replaceAll('/', '_'));
  }
  return out;
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return text;
  }
};

/**
 * For a secret that is an http(s) url (a `secretUrl()` setting), the pieces that may hold its
 * credential, so neither a plugin that takes the url apart nor a service that echoes the token
 * back can show the secret part. Each as written in the value and as the URL parser normalizes
 * it, and the path segments and query parts also percent-decoded:
 * - the whole url, the part after the origin (path and query), the path, the query;
 * - every path suffix that ends at the last segment (`4417/<token>`, `<token>`);
 * - every path segment on its own;
 * - every query `name=value` pair and every query value on its own.
 * `clearForms` drops forms shorter than `MIN_SECRET_CHARS`, so short segments such as `api` stay
 * readable; a longer generic one (`webhooks`) is redacted too, which only over-redacts. The
 * origin alone is not a secret: the install dialog and the fetch errors name it.
 */
export function secretUrlForms(secret: string): string[] {
  let u: URL;
  try {
    u = new URL(secret);
  } catch {
    return [];
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return [];
  const out = [u.href, `${u.pathname}${u.search}`, u.pathname, u.search];
  const authority = secret.indexOf('//');
  const tail = authority < 0 ? -1 : secret.indexOf('/', authority + 2);
  const written = tail < 0 ? '' : (secret.slice(tail).split('#')[0] ?? '');
  if (written !== '') out.push(written);
  const at = written.indexOf('?');
  const writtenPath = at < 0 ? written : written.slice(0, at);
  const writtenQuery = at < 0 ? '' : written.slice(at + 1);
  for (const path of new Set([writtenPath, u.pathname])) {
    const segments = path.split('/').filter((x) => x !== '');
    for (let i = 0; i < segments.length; i++) {
      const suffix = segments.slice(i).join('/');
      const one = segments[i] ?? '';
      out.push(suffix, decoded(suffix), one, decoded(one));
    }
  }
  for (const query of new Set([writtenQuery, u.search.slice(1)])) {
    for (const pair of query.split('&')) {
      if (pair === '') continue;
      out.push(pair, decoded(pair));
      const eq = pair.indexOf('=');
      if (eq >= 0) out.push(pair.slice(eq + 1), decoded(pair.slice(eq + 1)));
    }
  }
  return [...new Set(out)].filter((form) => form !== '/' && form !== '' && form !== '?');
}

function clearForms(secret: string): string[] {
  if (secret.length < MIN_SECRET_CHARS) return [];
  return [
    ...secretForms(secret).map((f) => f.form),
    JSON.stringify(secret).slice(1, -1),
    ...base64Fragments(secret),
    ...secretUrlForms(secret),
  ].filter((form) => form.length >= MIN_SECRET_CHARS);
}

/**
 * Replaces every secret (and its url-encoded, base64 and base64url forms, base64 at every byte
 * alignment, and its JSON-escaped form) with the placeholder, longest first so a secret that
 * contains another is replaced whole.
 */
export function createRedactor(secrets: string[]): (text: string) => string {
  const ordered = [...new Set(secrets.flatMap(clearForms))].sort((a, b) => b.length - a.length);
  if (ordered.length === 0) return (text) => text;
  return (text) => {
    let out = text;
    for (const form of ordered) out = out.split(form).join(SECRET_PLACEHOLDER);
    return out;
  };
}

/** Redacts every string value (not object keys) inside a JSON value. */
export function redactJson(redact: (s: string) => string, value: JsonValue): JsonValue {
  return mapStrings(value, redact);
}

function mapStrings(value: JsonValue, fn: (s: string) => string): JsonValue {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, fn));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) out[key] = mapStrings(item, fn);
    }
    return out;
  }
  return value;
}

export interface SecretEntry {
  /** The settings field, '.'-joined when nested. */
  path: string;
  value: string;
  /** A `secretUrl()` setting: only ever the start of a request url (see `createTokenizer`). */
  url?: boolean | undefined;
}

const TOKEN_PREFIX = '__TRANSCODA_SECRET__';
const TOKEN_PATTERN = /__TRANSCODA_SECRET__[A-Za-z0-9_.]+?__(?:raw|url|form|b64|b64url|surl)__/g;
/** The token kind of a secret url: `<origin>/<token>` stands for the whole url (fetch-proxy.ts). */
export const SECRET_URL_TOKEN = 'surl';

/** The token grammar is [A-Za-z0-9_.] only: anything else in a field path becomes `_`. */
export function sanitizeSecretPath(path: string): string {
  return path.replace(/[^A-Za-z0-9_.]/g, '_');
}

export function secretToken(path: string, enc: SecretEncoding | typeof SECRET_URL_TOKEN): string {
  return `${TOKEN_PREFIX}${sanitizeSecretPath(path)}__${enc}__`;
}

/**
 * The url a secret url's token stands in for: its origin, then the token as the first path
 * segment. Still a url (the fetch message schema and the proxy's origin check read it as one) and
 * shows only the origin, which is not secret. The form the plugin sees is the normalized one
 * (`secretUrl()` transforms it), so that is the form looked for. Null when the value is no url.
 */
export function secretUrlToken(path: string, value: string): { form: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return { form: u.href, url: `${u.origin}/${secretToken(path, SECRET_URL_TOKEN)}` };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * For the fetch channel only: each secret occurrence becomes a plain-ASCII token naming the field
 * and the encoding found, so the server (which owns the secrets) can put the real value back. Text
 * outside the tokens still goes through `fallback` (the clear redactor) so a form the tokens do not
 * cover, such as base64 of a prefixed secret, never leaves the process.
 */
export function createTokenizer(
  entries: SecretEntry[],
  fallback: (text: string) => string,
): (text: string) => string {
  // The text each form is replaced with. A secret url has one form, the whole url as the plugin
  // sees it; any other form of it (encoded, cut up) is left to `fallback`, so it never leaves
  // the process and the proxy refuses the request.
  const byForm = new Map<string, string>();
  for (const { path, value, url } of entries) {
    if (value.length < MIN_SECRET_CHARS) continue;
    if (url === true) {
      const token = secretUrlToken(path, value);
      if (token !== null && !byForm.has(token.form)) byForm.set(token.form, token.url);
      continue;
    }
    for (const { form, enc } of secretForms(value)) {
      if (form.length >= MIN_SECRET_CHARS && !byForm.has(form)) {
        byForm.set(form, secretToken(path, enc));
      }
    }
  }
  if (byForm.size === 0) return fallback;
  const forms = [...byForm.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(forms.map(escapeRegExp).join('|'), 'g');
  // What `fallback` never touches: the tokens, and a secret url's whole replacement with its
  // origin (a path segment of the secret may also be a word of its host name).
  const surls = [...byForm.values()]
    .filter((v) => !v.startsWith(TOKEN_PREFIX))
    .sort((a, b) => b.length - a.length);
  const kept = new RegExp([...surls.map(escapeRegExp), TOKEN_PATTERN.source].join('|'), 'g');
  return (text) => {
    // One pass, so a token that was just written is never scanned again.
    const replaced = text.replace(pattern, (hit) => byForm.get(hit) ?? hit);
    let out = '';
    let last = 0;
    for (const m of replaced.matchAll(kept)) {
      out += fallback(replaced.slice(last, m.index)) + m[0];
      last = m.index + m[0].length;
    }
    return out + fallback(replaced.slice(last));
  };
}

export function tokenizeJson(tokenize: (s: string) => string, value: JsonValue): JsonValue {
  return mapStrings(value, tokenize);
}
