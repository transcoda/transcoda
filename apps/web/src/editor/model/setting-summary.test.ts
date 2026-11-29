import type { JsonValue } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { type FieldDef, fieldsFor } from './schema-fields.ts';
import { valueText } from './setting-summary.ts';

/**
 * An invented plugin node's settings, one per shape, as zod 4's `toJSONSchema` writes them (the
 * zod is beside each).
 */
const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    // z.object({ host: z.string(), port: z.number().int(), secure: z.boolean(), token: secret() })
    server: {
      description: 'Catalog server',
      type: 'object',
      properties: {
        host: { type: 'string', description: 'Host' },
        port: { type: 'integer', description: 'Port' },
        secure: { type: 'boolean', description: 'Verify TLS' },
        token: { type: 'string', 'x-transcoda': 'secret', description: 'Token' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags' },
      },
    },
    // z.array(z.object({ from: z.string(), to: z.string() }))
    renames: {
      description: 'Renames',
      type: 'array',
      items: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'From' },
          to: { type: 'string', description: 'To' },
        },
      },
    },
    // z.discriminatedUnion('kind', [{ kind: 'url', url }, { kind: 'folder', path, keep }])
    destination: {
      description: 'Destination',
      oneOf: [
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'url' },
            url: { type: 'string', format: 'uri', description: 'URL' },
          },
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'local-folder' },
            keep: { type: 'boolean', description: 'Keep source' },
            path: { type: 'string', description: 'Path' },
          },
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'none' },
            note: { type: 'boolean', description: 'Note' },
          },
        },
      ],
    },
    // z.array(z.number().int().min(1).max(8))
    channels: {
      description: 'Audio channels',
      type: 'array',
      items: { type: 'integer', minimum: 1, maximum: 8 },
    },
    // z.union([z.literal(24), z.literal(30)])
    fps: {
      description: 'Frame rate',
      anyOf: [
        { type: 'number', const: 24 },
        { type: 'number', const: 30 },
      ],
    },
  },
} as const satisfies JsonValue;

const fields = fieldsFor(SUMMARY_SCHEMA);
function field(key: string): FieldDef {
  const f = fields.find((x) => x.key === key);
  if (!f) throw new Error(`no ${key}`);
  return f;
}

describe('valueText: nested object', () => {
  const server = field('server');

  it('reads its first two telling values, then how many more are set', () => {
    expect(server.spec.kind).toBe('group');
    expect(valueText(server, { host: 'media.example', port: 8080 })).toBe('media.example, 8080');
    expect(
      valueText(server, {
        host: 'media.example',
        port: 8080,
        secure: true,
        token: 'x',
        tags: ['a'],
      }),
    ).toBe('media.example, 8080, +3');
  });

  it('names a switch, a secret and a list by their label when nothing more telling is set', () => {
    expect(valueText(server, { secure: false, token: 'x' })).toBe('Verify TLS off, Token set');
    expect(valueText(server, { tags: ['a', 'b'] })).toBe('Tags 2');
  });

  it('reads "not set" when nothing inside is set, skipping empty text and lists', () => {
    expect(valueText(server, {})).toBe('not set');
    expect(valueText(server, { host: '', tags: [] })).toBe('not set');
    expect(valueText(server, null)).toBe('not set');
  });

  it('cuts one long value so the next still shows', () => {
    const host = 'a-very-long-host-name.media.example';
    expect(valueText(server, { host, port: 1 })).toBe('a-very-long-host-name.m…, 1');
  });
});

describe('valueText: list of objects', () => {
  const renames = field('renames');

  it('reads the row count and the first row', () => {
    expect(renames.spec.kind).toBe('object-list');
    expect(valueText(renames, [{ from: 'intro', to: 'opening' }])).toBe('1 · intro, opening');
    expect(
      valueText(renames, [
        { from: 'intro', to: 'opening' },
        { from: 'outro', to: 'credits' },
      ]),
    ).toBe('2 · intro, opening');
  });

  it('reads "none" when empty, and only the count when the first row is blank', () => {
    expect(valueText(renames, [])).toBe('none');
    expect(valueText(renames, [{}, { from: 'a' }])).toBe('2');
  });
});

describe('valueText: discriminated union', () => {
  const destination = field('destination');

  it('reads the chosen variant, then its first telling value', () => {
    expect(destination.spec.kind).toBe('variant');
    expect(valueText(destination, { kind: 'url', url: 'https://cdn.example/in' })).toBe(
      'url: https://cdn.example/in',
    );
    // The path tells more than the switch before it.
    expect(valueText(destination, { kind: 'local-folder', keep: true, path: '/srv/out' })).toBe(
      'Local folder: /srv/out',
    );
  });

  it('reads the variant alone when it has no telling value, and "set" for an unknown one', () => {
    expect(valueText(destination, { kind: 'none', note: true })).toBe('None');
    expect(valueText(destination, { kind: 'url' })).toBe('url');
    expect(valueText(destination, { kind: 'ftp' })).toBe('set');
  });
});

describe('valueText: numbers', () => {
  it('a number choice reads as the number', () => {
    expect(field('fps').spec.kind).toBe('number-enum');
    expect(valueText(field('fps'), 30)).toBe('30');
  });
});
