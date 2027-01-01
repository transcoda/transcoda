// Property tests (fast-check) for VMAF scoring's pure parts: whatever ffmpeg prints, the score is
// null or a number in 0..100; whatever the duration, the sampled segments lie inside the file.
import { fcRuns } from '@transcoda/shared/testing';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { parseVmafScore, sampleSegments } from './vmaf.ts';

const RUNS = fcRuns();

it('parseVmafScore never throws and gives null or a score in 0..100', async () => {
  const line = fc.oneof(
    fc.string(),
    fc.double().map((n) => `VMAF score: ${n}`),
    fc.stringMatching(/^VMAF score: [-+]?\d{1,4}(\.\d{1,8})?$/),
  );
  await fc.assert(
    fc.property(fc.array(line), (lines) => {
      const score = parseVmafScore(lines.join('\n'));
      if (score !== null) {
        expect(Number.isFinite(score)).toBe(true);
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(100);
      }
    }),
    RUNS,
  );
});

it('sampleSegments are inside the file, in order, and never empty', async () => {
  await fc.assert(
    fc.property(
      fc.double({ min: 0, max: 100_000, noNaN: true }),
      fc.integer({ min: 0, max: 20 }),
      fc.double({ min: 0.5, max: 60, noNaN: true }),
      (duration, count, length) => {
        const segs = sampleSegments(duration, count, length);
        expect(segs.length).toBeGreaterThan(0);
        let last = -1;
        for (const s of segs) {
          expect(s.start).toBeGreaterThanOrEqual(0);
          expect(s.start).toBeGreaterThan(last);
          expect(s.duration).toBeGreaterThan(0);
          if (duration > 0) expect(s.start + s.duration).toBeLessThanOrEqual(duration + 0.001);
          last = s.start;
        }
      },
    ),
    RUNS,
  );
});
