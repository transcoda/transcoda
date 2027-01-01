// Property tests (fast-check) for the worker protocol's header readers: whatever a worker sends,
// a value they return is one the routes can use as it is, and anything else is null.
import { fcRuns } from '@transcoda/shared/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseBearer, parseContentLength, parseInputIndex, parseSha256 } from './protocol.ts';

const RUNS = fcRuns();
const text = fc.oneof(fc.string(), fc.stringMatching(/^[0-9a-fA-F ]{0,70}$/), fc.constant(null));

describe('protocol headers (property)', () => {
  it('a sha-256 is 64 lower-case hex digits, or null', async () => {
    await fc.assert(
      fc.property(text, (h) => {
        const v = parseSha256(h);
        if (v !== null) expect(v).toMatch(/^[0-9a-f]{64}$/);
      }),
      RUNS,
    );
    await fc.assert(
      fc.property(fc.stringMatching(/^[0-9a-f]{64}$/), (h) => {
        expect(parseSha256(h.toUpperCase())).toBe(h);
      }),
      RUNS,
    );
  });

  it('a Content-Length is a safe non-negative integer that prints back as the digits sent', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.stringMatching(/^-?\d{0,20}$/), fc.constant(undefined)),
        (h) => {
          const n = parseContentLength(h);
          if (n === null) return;
          expect(Number.isSafeInteger(n) && n >= 0).toBe(true);
          expect(BigInt(n)).toBe(BigInt((h as string).trim()));
        },
      ),
      RUNS,
    );
    await fc.assert(
      fc.property(fc.nat(), (n) => {
        expect(parseContentLength(String(n))).toBe(n);
      }),
      RUNS,
    );
  });

  it('an input index is a whole number below 10000 written without a leading zero', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.stringMatching(/^\d{0,6}$/)), (h) => {
        const n = parseInputIndex(h);
        if (n === null) return;
        expect(String(n)).toBe(h);
        expect(n).toBeLessThan(10_000);
      }),
      RUNS,
    );
  });

  it('a bearer is printable ASCII without spaces, taken only after "Bearer "', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.string().map((v) => `Bearer ${v}`),
        ),
        (h) => {
          const v = parseBearer(h);
          if (v === null) return;
          expect(v).toMatch(/^[\x21-\x7e]{1,512}$/);
          expect(h.trim().endsWith(v)).toBe(true);
        },
      ),
      RUNS,
    );
    expect(parseBearer('Bearer tcd_abc')).toBe('tcd_abc');
    expect(parseBearer('Basic tcd_abc')).toBeNull();
    expect(parseBearer('Bearer a b')).toBeNull();
  });
});
