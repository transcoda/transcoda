import { fcRuns } from '@transcoda/shared/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { errorGroupKey, normalizeFrame } from './webhook.ts';

const fn = fc.stringMatching(/^[A-Za-z_$][\w$.]{0,20}$/);
const file = fc.oneof(
  fc.stringMatching(/^src\/[a-z]{1,8}(\/[A-Za-z]{1,8}){0,2}\.tsx?$/),
  fc
    .tuple(fc.stringMatching(/^[a-z]{1,8}(-[a-z]{1,6})?$/), fc.stringMatching(/^[\w-]{8}$/))
    .map(([name, hash]) => `/assets/${name}-${hash}.js`),
);
const pos = fc.tuple(fc.nat(99_999), fc.nat(9_999));

describe('webhook grouping, any frame', () => {
  it('normalizeFrame never throws nor grows a frame, and ignores line and column', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (frame) => {
        expect(normalizeFrame(frame).length).toBeLessThanOrEqual(frame.length);
      }),
      fcRuns(),
    );
    await fc.assert(
      fc.property(fn, file, pos, pos, (f, path, [l1, c1], [l2, c2]) => {
        expect(normalizeFrame(`at ${f} (${path}:${l1}:${c1})`)).toBe(
          normalizeFrame(`at ${f} (${path}:${l2}:${c2})`),
        );
      }),
      fcRuns(),
    );
  });

  it('errorGroupKey is always 16 hex characters', async () => {
    await fc.assert(
      fc.property(
        fc.string({ maxLength: 60 }),
        fc.string({ maxLength: 200 }),
        fc.array(fc.string({ maxLength: 200 }), { maxLength: 15 }),
        (name, message, stack) => {
          expect(errorGroupKey({ kind: 'error', route: '/', name, message, stack })).toMatch(
            /^[0-9a-f]{16}$/,
          );
        },
      ),
      fcRuns(),
    );
  });
});
