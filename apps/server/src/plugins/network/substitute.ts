// Putting a plugin's secrets back into its request: the host sent tokens
// (`__TRANSCODA_SECRET__<field>__<encoding>__`, plugin-host/redact.ts) in their place, and this
// replaces each with the real value of that plugin's own secret field, after the proxy's origin
// check (fetch-proxy.ts). A secret url's token stands for a whole url (`leadingSecretUrl`).
import {
  type FetchFailure,
  type FetchInput,
  type JsonValue,
  SECRET_PLACEHOLDER,
} from '@transcoda/shared';
import {
  SECRET_URL_TOKEN,
  type SecretEncoding,
  sanitizeSecretPath,
} from '../../plugin-host/redact.ts';

/** Set by the server, never by the plugin. */
export const DROPPED_REQUEST_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'keep-alive',
  'trailer',
  'proxy-authorization',
  'proxy-connection',
  'expect',
]);

/** Same grammar as the host's tokenizer (plugin-host/redact.ts). */
const TOKEN_PATTERN = /__TRANSCODA_SECRET__([A-Za-z0-9_.]+?)__(raw|url|form|b64|b64url|surl)__/g;
/**
 * A secret url's token where it may stand: the first path segment right after the origin, so
 * the origin it is checked against is the only one written before it (redact.ts, `secretUrlToken`).
 */
const SECRET_URL_LEAD = /^(https?:\/\/[^/?#\\]*)\/__TRANSCODA_SECRET__([A-Za-z0-9_.]+?)__surl__/;
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;
const MAX_ECHOED_FIELD_CHARS = 100;

const encodeSecret = (value: string, enc: SecretEncoding): string => {
  switch (enc) {
    case 'raw':
      return value;
    case 'url':
      return encodeURIComponent(value);
    case 'form':
      return new URLSearchParams([['', value]]).toString().slice(1);
    case 'b64':
      return Buffer.from(value).toString('base64');
    case 'b64url':
      return Buffer.from(value).toString('base64url');
  }
};

/** Keys are sanitised like the tokens' field paths; two real paths that collide are refused. */
export function secretMap(values: Record<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  const origin = new Map<string, string>();
  for (const [path, value] of Object.entries(values)) {
    const key = sanitizeSecretPath(path);
    if (key.includes('__')) {
      throw new Error(`secret field "${path}" contains "__", which is ambiguous in tokens`);
    }
    const earlier = origin.get(key);
    if (earlier !== undefined && earlier !== path) {
      throw new Error(`secret fields "${earlier}" and "${path}" are ambiguous`);
    }
    origin.set(key, path);
    map.set(key, value);
  }
  return map;
}

const mapJson = (value: JsonValue, fn: (s: string) => string): JsonValue => {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((item) => mapJson(item, fn));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) out[key] = mapJson(item, fn);
    }
    return out;
  }
  return value;
};

const shownField = (field: string): string =>
  field.length > MAX_ECHOED_FIELD_CHARS ? `${field.slice(0, MAX_ECHOED_FIELD_CHARS)}...` : field;

/** A substituted request; `secretOrigin` is set when its url starts with a secret url. */
interface Substituted {
  input: FetchInput;
  secretOrigin: string | null;
}

/**
 * The url with a leading secret url token replaced by the real url, or null when it has none. The
 * token must name a secret url field of this plugin, and the origin written before it must be that
 * url's own origin: a plugin cannot send the secret url's path to another allowed origin. What
 * follows the token is appended as it is (the host replaced exactly the url the plugin built), but
 * it may not hold a "." or ".." path segment.
 */
function leadingSecretUrl(
  url: string,
  secrets: Map<string, string>,
  secretUrls: ReadonlySet<string>,
  one: (text: string) => string,
): { url: string; origin: string } | null {
  const m = SECRET_URL_LEAD.exec(url);
  if (m === null) return null;
  const [whole, before = '', field = ''] = m;
  const value = secrets.get(field);
  if (value === undefined || !secretUrls.has(field)) {
    throw new Failure(
      fail('refused', `secret "${shownField(field)}" is not a secret url of this integration`),
    );
  }
  let real: URL;
  let claimed: string;
  try {
    real = new URL(value);
    claimed = new URL(before).origin;
  } catch {
    throw new Failure(fail('refused', `secret url "${shownField(field)}" is not a valid url`));
  }
  if (real.username !== '' || real.password !== '') {
    throw new Failure(fail('refused', 'credentials in the url are not allowed'));
  }
  if (claimed !== real.origin) {
    throw new Failure(
      fail('refused', `secret url "${shownField(field)}" may only be sent to its own origin`),
    );
  }
  const rest = one(url.slice(whole.length));
  const climb = fail('refused', 'a "." or ".." segment after a secret url is not allowed');
  const restPath = rest.split(/[?#]/)[0] ?? '';
  if (restPath.split(/[/\\]/).some((segment) => DOT_SEGMENT.test(segment))) {
    throw new Failure(climb);
  }
  const joined = `${real.href}${rest}`;
  // However the parser reads what follows (tabs and new lines dropped, `\` as `/`), the path
  // must still begin with the secret url's own path.
  let path: string;
  try {
    path = new URL(joined).pathname;
  } catch {
    throw new Failure(fail('refused', 'url is not valid'));
  }
  if (!path.startsWith(real.pathname)) throw new Failure(climb);
  return { url: joined, origin: real.origin };
}

/**
 * Puts the real secret values back into url, header values, body and auth. Throws a `Failure` (the
 * field name only, never a value) for a token that names a field the plugin does not own. Nothing
 * is sent anywhere before this has finished for the whole input. Responses are not scanned: a
 * service that echoes the key back hands it to the plugin (accepted, see the plugin docs).
 *
 * A secret url (`secretUrls`) goes only where its own token kind stands, at the start of the url;
 * any other token of it, or that token anywhere else, is refused.
 */
export function substituteInput(
  input: FetchInput,
  secrets: Map<string, string>,
  secretUrls: ReadonlySet<string>,
): Substituted {
  if (input.auth && 'header' in input.auth) {
    const name = input.auth.header.name;
    if (DROPPED_REQUEST_HEADERS.has(name.toLowerCase())) {
      throw new Failure(fail('refused', `header "${name}" cannot be set`));
    }
  }
  if (JSON.stringify(input).includes(SECRET_PLACEHOLDER)) {
    throw new Failure(
      fail(
        'refused',
        `the request contains ${SECRET_PLACEHOLDER}, a secret that could not be recognized: send credentials with auth, and use a structured JSON body instead of a pre-serialized string`,
      ),
    );
  }
  const one = (text: string): string =>
    text.replace(
      TOKEN_PATTERN,
      (_hit, field: string, enc: SecretEncoding | typeof SECRET_URL_TOKEN) => {
        const value = secrets.get(field);
        if (value === undefined) {
          throw new Failure(
            fail(
              'refused',
              `secret "${shownField(field)}" is not a secret field of this integration`,
            ),
          );
        }
        if (enc === SECRET_URL_TOKEN || secretUrls.has(field)) {
          throw new Failure(
            fail(
              'refused',
              `secret url "${shownField(field)}" may only be the start of the request url`,
            ),
          );
        }
        return encodeSecret(value, enc);
      },
    );
  const lead = leadingSecretUrl(input.url, secrets, secretUrls, one);
  const out: FetchInput = {
    ...input,
    url: lead === null ? one(input.url) : lead.url,
    headers: Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k, one(v)])),
  };
  if (input.body !== undefined) {
    out.body = typeof input.body === 'string' ? one(input.body) : mapJson(input.body, one);
  }
  const { auth } = input;
  if (auth) {
    if ('basic' in auth) {
      const username = one(auth.basic.username);
      if (username.includes(':')) {
        throw new Failure(fail('refused', 'a Basic auth username cannot contain ":"'));
      }
      out.auth = { basic: { username, password: one(auth.basic.password) } };
    } else if ('bearer' in auth) out.auth = { bearer: one(auth.bearer) };
    else if ('header' in auth)
      out.auth = { header: { name: auth.header.name, value: one(auth.header.value) } };
    else out.auth = { query: { name: auth.query.name, value: one(auth.query.value) } };
  }
  return { input: out, secretOrigin: lead?.origin ?? null };
}

export const fail = (kind: FetchFailure['error']['kind'], message: string): FetchFailure => ({
  ok: false,
  error: { kind, message },
});

export class Failure extends Error {
  constructor(readonly failure: FetchFailure) {
    super(failure.error.message);
  }
}
