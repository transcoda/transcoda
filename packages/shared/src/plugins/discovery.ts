import { z } from 'zod';

/**
 * How a plugin's service can be found on the network (SDK 1.7.0): data only, read by core from
 * the checked manifest. Core does all of the probing; a plugin never runs code to discover. The
 * bounds here are the ones core enforces too, so a custom catalog cannot widen them.
 */
export const DISCOVERY_BOUNDS = {
  hostnames: 8,
  ports: 3,
  probes: 3,
  jsonChecks: 4,
  pathLength: 128,
  bodyIncludesLength: 80,
  equalsLength: 128,
  fieldLength: 128,
} as const;

/**
 * A Docker service name: one DNS label, starting with a letter so no resolver reads it as an
 * IPv4 number, and never `localhost`.
 */
const HostnameSchema = z
  .string()
  .regex(/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'hostname must be one lower-case DNS label')
  .refine((h) => h !== 'localhost', 'hostname must not be localhost');

/** A dotted path into a JSON answer (`Version`, `data.name`): at most 4 own-property steps. */
const FieldSchema = z
  .string()
  .max(DISCOVERY_BOUNDS.fieldLength)
  .regex(/^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,64}){0,3}$/, 'field must be a dotted JSON path');

/**
 * A request path on the service: absolute, no `..`, no fragment, no second leading slash (which
 * would name another host). Never one of the setup pages that carry an API key.
 */
const ProbePathSchema = z
  .string()
  .max(DISCOVERY_BOUNDS.pathLength)
  .regex(/^\/(?!\/)[A-Za-z0-9\-._~/?=&%]*$/, 'path must start with / and use plain URL characters')
  .refine((p) => !p.includes('..'), 'path must not contain ..')
  .refine((p) => !/^\/initialize\b/i.test(p), 'path must not read a setup page');

const JsonCheckSchema = z
  .object({
    field: FieldSchema,
    /** The field's value as text must be exactly this. */
    equals: z.string().max(DISCOVERY_BOUNDS.equalsLength).optional(),
    /** The field must hold a string, number or boolean. */
    present: z.literal(true).optional(),
  })
  .refine(
    (c) => c.equals !== undefined || c.present !== undefined,
    'a json check needs equals or present',
  );

export const DiscoveryProbeSchema = z
  .object({
    path: ProbePathSchema,
    /** The status the answer must have; default 200. */
    status: z.number().int().min(100).max(599).optional(),
    json: z.array(JsonCheckSchema).min(1).max(DISCOVERY_BOUNDS.jsonChecks).optional(),
    /** A literal the body must contain (never a regex: the server runs no plugin regex). */
    bodyIncludes: z.string().min(1).max(DISCOVERY_BOUNDS.bodyIncludesLength).optional(),
    /** Read only for the version or name, never a matcher: a miss leaves them empty. */
    read: z.literal(true).optional(),
  })
  .refine(
    (p) => p.read === true || p.json !== undefined || p.bodyIncludes !== undefined,
    'a matching probe needs json or bodyIncludes',
  );
export type DiscoveryProbe = z.infer<typeof DiscoveryProbeSchema>;

const FieldRefSchema = z.object({ probe: z.number().int().min(0), field: FieldSchema });

export const PluginDiscoverySchema = z
  .object({
    /** The url setting a find fills; must be a `$settings.<setting>` entry of `allowedOrigins`. */
    setting: z.string().min(1).max(200),
    /** Docker service names to try, best first. */
    hostnames: z.array(HostnameSchema).max(DISCOVERY_BOUNDS.hostnames).optional(),
    ports: z.array(z.number().int().min(1).max(65_535)).min(1).max(DISCOVERY_BOUNDS.ports),
    scheme: z.enum(['http', 'https']).optional(),
    /** Tried in order; every matching probe must match, and the first miss stops. */
    probes: z.array(DiscoveryProbeSchema).min(1).max(DISCOVERY_BOUNDS.probes),
    version: FieldRefSchema.optional(),
    name: FieldRefSchema.optional(),
    /** A named built-in UDP discovery, never a free-form payload. */
    broadcast: z.enum(['jellyfin']).optional(),
  })
  .refine((d) => d.probes.some((p) => p.read !== true), 'discovery needs a matching probe')
  .refine(
    (d) => [d.version, d.name].every((r) => r === undefined || r.probe < d.probes.length),
    'version and name must name one of the probes',
  )
  .refine((d) => new Set(d.ports).size === d.ports.length, 'ports must not repeat')
  .refine(
    (d) => new Set(d.hostnames ?? []).size === (d.hostnames ?? []).length,
    'hostnames must not repeat',
  );
export type PluginDiscovery = z.infer<typeof PluginDiscoverySchema>;

/** Most bytes of a probe's answer that are read; the rest is never looked at. */
export const DISCOVERY_BODY_BYTES = 65_536;

/** What one probe got back: the status and up to `DISCOVERY_BODY_BYTES` of the body as text. */
export interface DiscoveryAnswer {
  status: number;
  body: string;
}

export interface DiscoveryMatch {
  match: boolean;
  /** Only a value that passes `DISCOVERY_VERSION_PATTERN`; null otherwise. */
  version: string | null;
  /** Only a short, printable value that does not look like a key; null otherwise. */
  name: string | null;
}

export const DISCOVERY_VERSION_PATTERN = /^v?\d{1,6}(\.\d{1,6}){1,3}([-+][0-9A-Za-z.]{1,32})?$/;
export const DISCOVERY_NAME_MAX = 64;

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** The value at a dotted path, own properties of plain objects only. */
export function discoveryField(json: unknown, field: string): unknown {
  let at: unknown = json;
  for (const step of field.split('.')) {
    if (typeof at !== 'object' || at === null || Array.isArray(at)) return undefined;
    if (!Object.hasOwn(at, step)) return undefined;
    at = (at as Record<string, unknown>)[step];
  }
  return at;
}

function scalarText(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return String(v);
  return null;
}

/** Whether one answer satisfies one probe's status, JSON and body checks. */
export function discoveryProbeMatches(probe: DiscoveryProbe, answer: DiscoveryAnswer): boolean {
  if (answer.status !== (probe.status ?? 200)) return false;
  if (probe.bodyIncludes !== undefined && !answer.body.includes(probe.bodyIncludes)) return false;
  if (probe.json !== undefined) {
    const json = parseJson(answer.body);
    for (const check of probe.json) {
      const text = scalarText(discoveryField(json, check.field));
      if (text === null) return false;
      if (check.equals !== undefined && text !== check.equals) return false;
    }
  }
  return true;
}

/** A version as shown, or null when it does not look like one. */
export function discoveryVersion(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return DISCOVERY_VERSION_PATTERN.test(s) ? s : null;
}

/**
 * A word that looks like a key or token rather than a name: 20 or more characters of letters,
 * digits and `+/=_-` with a digit in it.
 */
function looksLikeKey(word: string): boolean {
  return word.length >= 20 && /^[A-Za-z0-9+/=_-]+$/.test(word) && /\d/.test(word);
}

/** An instance name as shown, or null: printable, at most 64 characters, nothing key-like. */
export function discoveryName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.length === 0 || s.length > DISCOVERY_NAME_MAX) return null;
  if (/\p{C}/u.test(s)) return null;
  if (s.split(/\s+/).some(looksLikeKey)) return null;
  return s;
}

/**
 * Judges a service from its probes' answers (`answers[i]` for `spec.probes[i]`; null: no answer).
 * Every matching probe must match; read probes only feed the version and name, and only once
 * the service matched. Nothing else of an answer ever leaves this function.
 */
export function discoveryMatch(
  spec: PluginDiscovery,
  answers: readonly (DiscoveryAnswer | null)[],
): DiscoveryMatch {
  const none: DiscoveryMatch = { match: false, version: null, name: null };
  for (const [i, probe] of spec.probes.entries()) {
    if (probe.read === true) continue;
    const answer = answers[i];
    if (!answer || !discoveryProbeMatches(probe, answer)) return none;
  }
  const read = (ref: PluginDiscovery['version']): unknown => {
    if (ref === undefined) return undefined;
    const answer = answers[ref.probe];
    const probe = spec.probes[ref.probe];
    if (!answer || !probe || answer.status !== (probe.status ?? 200)) return undefined;
    return discoveryField(parseJson(answer.body), ref.field);
  };
  return {
    match: true,
    version: discoveryVersion(read(spec.version)),
    name: discoveryName(read(spec.name)),
  };
}
