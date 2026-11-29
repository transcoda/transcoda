import type { JsonValue } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import {
  clientIssue,
  defaultsOf,
  differsFromDefault,
  type FieldDef,
  fieldShown,
  fieldsFor,
  isAdvancedPluginSetting,
  issuesFor,
  nullOnClear,
} from './schema-fields.ts';

/**
 * The schema shapes a plugin author can write, as the form sees them: each property is zod 4's
 * `toJSONSchema(schema, { io: 'input' })` output for the zod shown beside it, which is what the
 * SDK publishes (`packages/sdk/src/node.ts`, `integration.ts`). docs/settings-forms.md lists the
 * result ("Supported shapes"); a shape that still falls back to raw JSON is pinned here so a
 * change to it is a decision, not an accident.
 */
const SHAPES = {
  type: 'object',
  properties: {
    // z.string().nullable().default(null)
    folder: { default: null, description: 'Folder', type: ['string', 'null'] },
    // z.boolean().nullable()
    flag: { type: ['boolean', 'null'], description: 'Flag' },
    // z.number().int().min(0).max(10).nullable()
    level: {
      anyOf: [{ type: 'integer', minimum: 0, maximum: 10 }, { type: 'null' }],
      description: 'Level',
    },
    // z.enum(['low', 'high']).nullable().default(null)
    tier: {
      default: null,
      anyOf: [{ type: 'string', enum: ['low', 'high'] }, { type: 'null' }],
      description: 'Tier',
    },
    // z.union([z.literal('fast'), z.literal('slow')]).default('fast')
    speed: {
      default: 'fast',
      anyOf: [
        { type: 'string', const: 'fast' },
        { type: 'string', const: 'slow' },
      ],
      description: 'Speed',
    },
    // z.string().optional()
    note: { type: 'string', description: 'Note' },
    // z.object({ host: z.string(), port: z.number().int() })
    server: {
      type: 'object',
      properties: { host: { type: 'string' }, port: { type: 'integer' } },
      required: ['host', 'port'],
      description: 'Server',
    },
    // z.object({ a: z.string() }).nullable().default(null)
    extra: {
      default: null,
      anyOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'null' },
      ],
      description: 'Extra',
    },
    // z.array(z.object({ from: z.string(), to: z.string() })).default([])
    renames: {
      default: [],
      type: 'array',
      items: {
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' } },
        required: ['from', 'to'],
      },
      description: 'Renames',
    },
    // z.array(z.number())
    sizes: { type: 'array', items: { type: 'number' }, description: 'Sizes' },
    // z.union([z.string(), z.number()])
    either: { type: ['string', 'number'], description: 'Either' },
    // z.discriminatedUnion('kind', [...])
    target: {
      oneOf: [
        {
          type: 'object',
          properties: { kind: { type: 'string', const: 'folder' }, path: { type: 'string' } },
          required: ['kind', 'path'],
        },
        {
          type: 'object',
          properties: { kind: { type: 'string', const: 'url' }, url: { type: 'string' } },
          required: ['kind', 'url'],
        },
      ],
      description: 'Target',
    },
    // z.boolean().default(false)
    notify: { type: 'boolean', default: false, description: 'Notify' },
    // z.string().meta({ 'x-transcoda-show-when': { notify: true } })
    channel: {
      type: 'string',
      description: 'Channel',
      'x-transcoda-show-when': { notify: true },
    },
    // z.number().int().meta({ 'x-transcoda-show-when': { level: 3 } })
    depth: { type: 'integer', description: 'Depth', 'x-transcoda-show-when': { level: 3 } },
    // z.union([z.literal(24), z.literal(30), z.literal(60)]).default(30)
    fps: {
      default: 30,
      anyOf: [
        { type: 'number', const: 24 },
        { type: 'number', const: 30 },
        { type: 'number', const: 60 },
      ],
      description: 'Frame rate',
    },
    // z.union([z.literal(1), z.literal(2)]).nullable()
    passes: {
      anyOf: [
        {
          anyOf: [
            { type: 'number', const: 1 },
            { type: 'number', const: 2 },
          ],
        },
        { type: 'null' },
      ],
      description: 'Passes',
    },
    // z.literal([64, 96, 128, 160, 192, 256]).optional()
    kbps: { type: 'number', enum: [64, 96, 128, 160, 192, 256], description: 'Bitrate' },
    // z.array(z.number().int().min(1).max(8)).default([])
    channels: {
      default: [],
      type: 'array',
      items: { type: 'integer', minimum: 1, maximum: 8 },
      description: 'Channels',
    },
    // z.record(z.string(), z.string()).optional()
    headers: {
      type: 'object',
      propertyNames: { type: 'string' },
      additionalProperties: { type: 'string' },
      description: 'Headers',
    },
    // z.string().optional().meta({ 'x-transcoda-advanced': true })
    userAgent: { type: 'string', description: 'User agent', 'x-transcoda-advanced': true },
    // z.string().nullable()
    label: { type: ['string', 'null'], description: 'Label' },
  },
  required: [
    'flag',
    'level',
    'server',
    'sizes',
    'either',
    'target',
    'channel',
    'depth',
    'passes',
    'label',
  ],
} as const satisfies JsonValue;

const fields = fieldsFor(SHAPES);

function field(key: string): FieldDef {
  const f = fields.find((x) => x.key === key);
  if (!f) throw new Error(`no field ${key}`);
  return f;
}

describe('supported settings shapes', () => {
  it('a nullable scalar gets the control of its non-null type', () => {
    expect(field('folder').spec).toEqual({ kind: 'text' });
    expect(field('folder').default).toBeNull();
    expect(field('flag').spec).toEqual({ kind: 'boolean' });
    expect(field('level').spec).toMatchObject({ kind: 'number', integer: true, min: 0, max: 10 });
    expect(field('tier').spec).toEqual({
      kind: 'enum',
      options: ['low', 'high'],
      control: 'segmented',
    });
  });

  it('a nullable field keeps its label, required flag and default from the outer schema', () => {
    expect(field('level')).toMatchObject({ label: 'Level', required: true });
    expect(field('tier')).toMatchObject({ label: 'Tier', required: false, default: null });
  });

  it('a union of string literals is an enum', () => {
    expect(field('speed').spec).toEqual({
      kind: 'enum',
      options: ['fast', 'slow'],
      control: 'segmented',
    });
    expect(field('speed').default).toBe('fast');
  });

  it('an optional setting is a field that is not required', () => {
    expect(field('note')).toMatchObject({ required: false, spec: { kind: 'text' } });
  });

  it('a stored null counts as the null default, and nested objects compare in any key order', () => {
    expect(differsFromDefault(field('folder'), null)).toBe(false);
    expect(differsFromDefault(field('folder'), 'media')).toBe(true);
    const nested: FieldDef = { ...field('server'), default: { host: 'a', port: 1 } };
    expect(differsFromDefault(nested, { port: 1, host: 'a' })).toBe(false);
    expect(differsFromDefault(nested, { port: 2, host: 'a' })).toBe(true);
  });

  it('show-when takes booleans and numbers as well as strings', () => {
    expect(field('channel').showWhen).toEqual({ notify: true });
    expect(fieldShown(field('channel'), {}, fields)).toBe(false);
    expect(fieldShown(field('channel'), { notify: true }, fields)).toBe(true);
    expect(field('depth').showWhen).toEqual({ level: 3 });
    expect(fieldShown(field('depth'), { level: 3 }, fields)).toBe(true);
    expect(fieldShown(field('depth'), { level: 2 }, fields)).toBe(false);
  });
});

describe('nested, list and union shapes', () => {
  it('a nested object is a group of its own fields, required as the inner schema says', () => {
    const spec = field('server').spec;
    expect(spec.kind).toBe('group');
    if (spec.kind !== 'group') return;
    expect(spec.fields.map((f) => [f.key, f.spec.kind, f.required])).toEqual([
      ['host', 'text', true],
      ['port', 'number', true],
    ]);
  });

  it('a nullable object with a null default is a group too, not required', () => {
    expect(field('extra')).toMatchObject({ required: false, default: null, nullable: true });
    expect(field('extra').spec).toMatchObject({ kind: 'group', fields: [{ key: 'a' }] });
  });

  it('an array of objects is a row editor whose new rows take the item defaults', () => {
    const spec = field('renames').spec;
    expect(spec).toMatchObject({ kind: 'object-list', fields: [{ key: 'from' }, { key: 'to' }] });
    if (spec.kind !== 'object-list') return;
    expect(defaultsOf(spec.fields)).toEqual({});
  });

  it('an array of numbers is a number list, bounded per entry', () => {
    expect(field('sizes').spec).toEqual({ kind: 'number-list', integer: false });
    expect(field('channels').spec).toEqual({
      kind: 'number-list',
      integer: true,
      min: 1,
      max: 8,
    });
    expect(clientIssue(field('channels'), [2, 9])).toBe('Each must be at most 8');
    expect(clientIssue(field('channels'), [2, 6])).toBeNull();
  });

  it('a union of number literals is a choice of numbers, nullable or not', () => {
    expect(field('fps').spec).toEqual({
      kind: 'number-enum',
      options: [24, 30, 60],
      control: 'segmented',
    });
    expect(field('fps').default).toBe(30);
    expect(field('passes').spec).toEqual({
      kind: 'number-enum',
      options: [1, 2],
      control: 'segmented',
    });
    expect(field('kbps').spec).toEqual({
      kind: 'number-enum',
      options: [64, 96, 128, 160, 192, 256],
      control: 'select',
    });
    expect(clientIssue(field('fps'), 25)).toBe('Must be one of: 24, 30, 60');
  });

  it('a discriminated union picks its variant by the literal, then shows that variant', () => {
    expect(field('target').spec).toEqual({
      kind: 'variant',
      discriminator: 'kind',
      variants: [
        { value: 'folder', fields: [expect.objectContaining({ key: 'path', required: true })] },
        { value: 'url', fields: [expect.objectContaining({ key: 'url', required: true })] },
      ],
    });
  });

  it('a server message inside a nested setting lands on its inner field', () => {
    const messages = [
      ['server.port', 'Too big'],
      ['server', 'Whole box'],
      ['renames.1.to', 'Needs a setting'],
      ['renames.1', 'Bad row'],
      ['target.url', 'Invalid URL'],
      ['target.kind', 'Invalid option'],
      ['sizes.2', 'Too small'],
    ] as const;
    expect(issuesFor(field('server'), messages)).toEqual({
      issue: 'Whole box',
      inner: new Map([['port', 'Too big']]),
    });
    // A whole row, or the variant's tag, has no inner field: it shows on the frame.
    expect(issuesFor(field('renames'), messages)).toEqual({
      issue: 'Bad row',
      inner: new Map([['1.to', 'Needs a setting']]),
    });
    expect(issuesFor(field('target'), messages)).toEqual({
      issue: 'Invalid option',
      inner: new Map([['url', 'Invalid URL']]),
    });
    expect(issuesFor(field('sizes'), messages)).toEqual({ issue: 'Too small', inner: new Map() });
  });
});

describe('markers and nullable settings', () => {
  it('x-transcoda-advanced puts a setting under Advanced', () => {
    expect(field('userAgent').advanced).toBe(true);
    expect(isAdvancedPluginSetting(field('userAgent'))).toBe(true);
    expect(field('note').advanced).toBeUndefined();
  });

  it('a required nullable setting without a default stores null when emptied', () => {
    expect(field('label')).toMatchObject({
      required: true,
      nullable: true,
      spec: { kind: 'text' },
    });
    expect(nullOnClear(field('label'))).toBe(true);
    expect(clientIssue(field('label'), null)).toBeNull();
    expect(clientIssue(field('label'), undefined)).toBe('Required');
    // Optional or defaulted nullable settings clear by removing the key, as before.
    expect(nullOnClear(field('folder'))).toBe(false);
    expect(nullOnClear(field('note'))).toBe(false);
  });
});

describe('shapes that stay raw JSON', () => {
  // Still an editable JSON textarea with the server's message under it.
  it.each([
    // No one control can take either type: a text box cannot tell "5" the string from 5.
    ['either', 'a union of different types'],
    // A record has no fixed keys to make fields of.
    ['headers', 'a record'],
  ])('%s (%s) is raw', (key) => {
    expect(field(key).spec).toEqual({ kind: 'raw' });
  });
});
