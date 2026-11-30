import { describe, expect, it } from 'vitest';
import {
  DISCOVERY_VERSION_PATTERN,
  discoveryMatch,
  discoveryName,
  discoveryVersion,
  type PluginDiscovery,
  PluginDiscoverySchema,
} from './discovery.ts';
import { PluginManifestSchema } from './types.ts';

const arr: PluginDiscovery = {
  setting: 'url',
  hostnames: ['sonarr'],
  ports: [8989],
  probes: [
    { path: '/ping', json: [{ field: 'status', equals: 'OK' }] },
    { path: '/login', bodyIncludes: '<title>Login - Sonarr</title>' },
    { path: '/Content/manifest.json', read: true },
  ],
  name: { probe: 2, field: 'name' },
};

const media: PluginDiscovery = {
  setting: 'url',
  ports: [8096],
  probes: [
    { path: '/System/Info/Public', json: [{ field: 'ProductName', equals: 'Media Server' }] },
  ],
  version: { probe: 0, field: 'Version' },
  name: { probe: 0, field: 'ServerName' },
  broadcast: 'jellyfin',
};

const ok = (body: unknown, status = 200) => ({
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

describe('PluginDiscoverySchema', () => {
  it('takes a well-formed description and the manifest carries it as an optional field', () => {
    expect(PluginDiscoverySchema.safeParse(arr).success).toBe(true);
    expect(PluginDiscoverySchema.safeParse(media).success).toBe(true);
    const manifest = {
      name: 'svc',
      version: '1.0.0',
      sdk: '^1',
      nodes: [],
      integration: 'svc',
      triggers: [],
      hooks: [],
    };
    expect(PluginManifestSchema.parse(manifest).discovery).toBeUndefined();
    expect(PluginManifestSchema.parse({ ...manifest, discovery: arr }).discovery).toEqual(arr);
    expect(
      PluginManifestSchema.safeParse({ ...manifest, discovery: { setting: 'url' } }).success,
    ).toBe(false);
  });

  it.each([
    ['more than 3 ports', { ports: [1, 2, 3, 4] }],
    ['no port', { ports: [] }],
    ['a port out of range', { ports: [70_000] }],
    ['a repeated port', { ports: [8989, 8989] }],
    ['more than 8 hostnames', { hostnames: 'abcdefghi'.split('') }],
    ['a dotted hostname', { hostnames: ['sonarr.example.com'] }],
    ['localhost', { hostnames: ['localhost'] }],
    ['a numeric hostname', { hostnames: ['167772161'] }],
    ['an upper-case hostname', { hostnames: ['Sonarr'] }],
    ['a free-form broadcast', { broadcast: 'who is anyone?' }],
    ['a scheme other than http(s)', { scheme: 'ftp' }],
    ['no probe', { probes: [] }],
    ['only read probes', { probes: [{ path: '/a', read: true }] }],
    ['a probe without a matcher', { probes: [{ path: '/ping' }] }],
    ['a relative path', { probes: [{ path: 'ping', bodyIncludes: 'x' }] }],
    ['a protocol-relative path', { probes: [{ path: '//other/x', bodyIncludes: 'x' }] }],
    ['a path with ..', { probes: [{ path: '/a/../b', bodyIncludes: 'x' }] }],
    ['a path with a fragment', { probes: [{ path: '/a#b', bodyIncludes: 'x' }] }],
    [
      'a setup page that holds the key',
      { probes: [{ path: '/initialize.json', bodyIncludes: 'x' }] },
    ],
    ['a long bodyIncludes', { probes: [{ path: '/a', bodyIncludes: 'x'.repeat(81) }] }],
    ['a json check with nothing to check', { probes: [{ path: '/a', json: [{ field: 'a' }] }] }],
    [
      'more than 4 json checks',
      {
        probes: [
          { path: '/a', json: [1, 2, 3, 4, 5].map((n) => ({ field: `f${n}`, present: true })) },
        ],
      },
    ],
    [
      'a field that is not a dotted path',
      { probes: [{ path: '/a', json: [{ field: 'a[0]', present: true }] }] },
    ],
    ['a version from a probe that does not exist', { version: { probe: 3, field: 'v' } }],
  ])('refuses %s', (_label, change) => {
    expect(PluginDiscoverySchema.safeParse({ ...arr, ...change }).success).toBe(false);
  });
});

describe('discoveryMatch', () => {
  const arrAnswers = [
    ok({ status: 'OK' }),
    ok('<html><title>Login - Sonarr</title></html>'),
    ok({ name: '4K Shows', apiKey: 'f0e1d2c3b4a5968778695a4b3c2d1e0f' }),
  ];

  it('matches when every matching probe matches, and reads the name from a read probe', () => {
    expect(discoveryMatch(arr, arrAnswers)).toEqual({
      match: true,
      version: null,
      name: '4K Shows',
    });
  });

  it('a missing read probe leaves the name empty but still matches', () => {
    expect(discoveryMatch(arr, [arrAnswers[0] ?? null, arrAnswers[1] ?? null, null])).toEqual({
      match: true,
      version: null,
      name: null,
    });
  });

  it.each([
    ['a missing answer', [null, arrAnswers[1], arrAnswers[2]]],
    ['the wrong status', [ok({ status: 'OK' }, 401), arrAnswers[1], arrAnswers[2]]],
    ['the wrong value', [ok({ status: 'NOPE' }), arrAnswers[1], arrAnswers[2]]],
    ['a body that is not JSON', [ok('OK'), arrAnswers[1], arrAnswers[2]]],
    ['another product', [arrAnswers[0], ok('<title>Login - Radarr</title>'), arrAnswers[2]]],
  ])('does not match on %s', (_label, answers) => {
    expect(discoveryMatch(arr, answers as never)).toEqual({
      match: false,
      version: null,
      name: null,
    });
  });

  it('reads a version and a name only when they pass the checks', () => {
    const answer = (v: unknown, n: unknown) =>
      discoveryMatch(media, [ok({ ProductName: 'Media Server', Version: v, ServerName: n })]);
    expect(answer('10.10.3', 'Den')).toEqual({ match: true, version: '10.10.3', name: 'Den' });
    expect(answer('f0e1d2c3b4a5968778695a4b3c2d1e0f', 'Den').version).toBeNull();
    expect(answer('10.10.3', 'f0e1d2c3b4a5968778695a4b3c2d1e0f').name).toBeNull();
    expect(answer('10.10.3', 'x'.repeat(65)).name).toBeNull();
    expect(answer('10.10.3', 'a‮b').name).toBeNull();
    expect(answer(10, { a: 1 })).toEqual({ match: true, version: null, name: null });
  });

  it('reads only own properties of plain objects', () => {
    const spec = { ...media, name: { probe: 0, field: 'constructor' } };
    expect(discoveryMatch(spec, [ok({ ProductName: 'Media Server' })]).name).toBeNull();
    const nested = { ...media, name: { probe: 0, field: 'a.b' } };
    expect(
      discoveryMatch(nested, [ok({ ProductName: 'Media Server', a: { b: 'Den' } })]).name,
    ).toBe('Den');
    expect(
      discoveryMatch(nested, [ok({ ProductName: 'Media Server', a: ['Den'] })]).name,
    ).toBeNull();
  });
});

describe('discovery values', () => {
  it.each(['10.10.3', 'v4.0.20.3014', '2.4.1-develop.1', '1.2+build.5'])(
    'shows the version %s',
    (v) => {
      expect(discoveryVersion(v)).toBe(v);
    },
  );

  it.each([
    'f0e1d2c3b4a5968778695a4b3c2d1e0f',
    '12345678901234567890123456789012',
    '10',
    '1.2.3.4.5',
    '1.2.3-<script>',
    `1.2.3-${'a'.repeat(33)}`,
  ])('shows no version for %s', (v) => {
    expect(discoveryVersion(v)).toBeNull();
    expect(discoveryVersion(v) === null || DISCOVERY_VERSION_PATTERN.test(v)).toBe(true);
  });

  it.each([
    'f0e1d2c3b4a5968778695a4b3c2d1e0f',
    'dGhpcyBpcyBub3QgYSBrZXkgMTIz',
    'Den 0123456789abcdef0123456789abcdef',
    'MDEyMzQ1Njc4OWFiY2RlZg==',
  ])('shows no key-like name such as %s', (n) => {
    expect(discoveryName(n)).toBeNull();
  });
});
