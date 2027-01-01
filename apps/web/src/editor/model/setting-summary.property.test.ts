// Property tests (fast-check) for the card's summary of a plugin's nested settings: whatever a
// plugin stores (any JSON, valid for the schema or not), the line stays short and never shows raw
// JSON.
import type { JsonValue } from '@transcoda/shared';
import { fcRuns } from '@transcoda/shared/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fieldsFor } from './schema-fields.ts';
import { MAX_INNER_CHARS, valueText } from './setting-summary.ts';

const RUNS = fcRuns();

const inner = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Name' },
    port: { type: 'integer', description: 'Port' },
    on: { type: 'boolean', description: 'On' },
    tags: { type: 'array', items: { type: 'string' }, description: 'Tags' },
  },
} as const;

const fields = fieldsFor({
  type: 'object',
  properties: {
    group: { ...inner, description: 'Group' },
    rows: { type: 'array', items: inner, description: 'Rows' },
    variant: {
      description: 'Variant',
      oneOf: [
        {
          type: 'object',
          properties: { kind: { type: 'string', const: 'a' }, ...inner.properties },
        },
        { type: 'object', properties: { kind: { type: 'string', const: 'b' } } },
      ],
    },
  },
});

// Any JSON, and objects shaped like the schema with any values in them.
const anyValue = fc.jsonValue() as fc.Arbitrary<JsonValue>;
const shaped = fc.record(
  {
    kind: fc.constantFrom('a', 'b', 'c'),
    name: anyValue,
    port: anyValue,
    on: anyValue,
    tags: anyValue,
  },
  { requiredKeys: [] },
) as fc.Arbitrary<JsonValue>;
const value = fc.oneof(anyValue, shaped, fc.array(shaped, { maxLength: 4 }));

// Two inner values, the "+N" and the separators, the count or the variant's name.
const MAX_TEXT = 2 * MAX_INNER_CHARS + 20;

describe('valueText (property)', () => {
  it('stays short and never shows raw JSON for a nested setting', async () => {
    await fc.assert(
      fc.property(fc.constantFrom(...fields), value, (field, v) => {
        const text = valueText(field, v);
        // A plain string or number stored where an object belongs reads as it is.
        if (typeof v === 'string' || typeof v === 'number') return;
        expect(text.length, text).toBeLessThanOrEqual(MAX_TEXT);
        const json = JSON.stringify(v);
        if (json.length > 2) expect(text).not.toContain(json);
      }),
      RUNS,
    );
  });
});
