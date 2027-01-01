import { fcRuns } from '@transcoda/shared/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { measurementUsable } from '../model/model.ts';
import { parseLoudnorm } from './loudness.ts';

const KEYS = ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'];

describe('parseLoudnorm (property)', () => {
  it('never throws, and a measurement it returns is one loudnorm takes back', async () => {
    await fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 30 }), (lines) => {
        const r = parseLoudnorm(lines);
        if (r !== null && r !== 'silent') expect(measurementUsable(r)).toBe(true);
      }),
      fcRuns(),
    );
  });

  it('a block of any values gives a measurement, silent or null, never a bad number', async () => {
    const value = fc.oneof(
      fc.double({ noNaN: false }).map((n) => n.toFixed(2)),
      fc.constantFrom('-inf', 'inf', 'nan', '', '-0.00'),
      fc.string(),
    );
    await fc.assert(
      fc.property(fc.tuple(...KEYS.map(() => value)), (values) => {
        const lines = [
          '{',
          ...KEYS.map((k, i) => `\t${JSON.stringify(k)} : ${JSON.stringify(values[i])},`),
          '"x" : 0',
          '}',
        ];
        const r = parseLoudnorm(lines);
        expect(r).not.toBeNull();
        if (r !== 'silent') expect(measurementUsable(r as never)).toBe(true);
      }),
      fcRuns(),
    );
  });
});
