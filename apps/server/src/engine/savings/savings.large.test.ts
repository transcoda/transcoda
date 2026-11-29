import type { ProbeStream } from '@transcoda/shared';
import { expect, it } from 'vitest';
import { seededDb } from '../../db/repos/jobs/testing.ts';
import { estimateSavings } from './savings.ts';
import { addFile, addMeasured, deps, encodeGraph, h264, input, rawOf } from './testing.ts';

// Measured on a laptop (N raised to 50,000; eight streams and an 8 kB stored probe a file): 7 to
// 12 s for the whole estimate, the event loop never held longer than 100 to 260 ms (a slice is
// 20 ms; the rest is garbage collection), the heap at most about 90 MB above where it started,
// most of it parsed probes the next collection frees (nothing is kept per file). The test
// runs 20,000 to keep `pnpm test` quick and has no wall-clock bound (CI machines vary): it checks
// that the estimate gives the event loop back all the way through.
const N = 20_000;

it(`walks ${N} files in the background, never holding the event loop for long`, async () => {
  const db = seededDb();
  const graph = encodeGraph();
  for (let i = 0; i < 5; i++) await addMeasured(db, graph, h264(), 1000, 400 + i * 50);
  const codecs = ['h264', 'hevc', 'h264', 'mpeg2video'];
  db.transaction(() => {
    for (let i = 0; i < N; i++) {
      const streams: Partial<ProbeStream>[] = [
        { type: 'video', codec: codecs[i % 4] ?? 'h264', width: 1920, height: 1080 },
        { type: 'audio', codec: 'aac', language: 'eng' },
        { type: 'audio', codec: i % 3 === 0 ? 'ac3' : 'eac3', language: 'deu' },
        ...['eng', 'deu', 'fra', 'spa', 'ita'].map(
          (language): Partial<ProbeStream> => ({ type: 'subtitle', codec: 'subrip', language }),
        ),
      ];
      addFile(db, streams, 1_000_000 + i, { raw: rawOf(streams.length) });
    }
  })();

  // A timer every 10 ms: the longest gap between its ticks is the longest the estimate held the
  // loop (plus the timer's own lateness). It settles first (the setup above leaves garbage).
  let last = performance.now();
  let longest = 0;
  let ticks = 0;
  let peak = 0;
  const timer = setInterval(() => {
    const t = performance.now();
    peak = Math.max(peak, process.memoryUsage().heapUsed);
    longest = Math.max(longest, t - last);
    last = t;
    ticks += 1;
  }, 10);
  await new Promise((resolve) => setTimeout(resolve, 200));
  longest = 0;
  ticks = 0;
  peak = 0;
  const heap = process.memoryUsage().heapUsed;
  const started = performance.now();
  let progressCalls = 0;
  const r = await estimateSavings(deps(db), input(graph), new AbortController().signal, () => {
    progressCalls += 1;
  });
  const took = performance.now() - started;
  clearInterval(timer);
  const grew = peak - heap;
  process.stdout.write(
    `savings estimate: ${N} files in ${Math.round(took)} ms, longest stall ${Math.round(longest)} ms, ` +
      `${ticks} timer ticks, heap peak +${Math.round(grew / 1e6)} MB\n`,
  );

  expect(r.files.files).toBe(N);
  expect(r.encode.files).toBe((N / 4) * 3);
  expect(r.noReplace.files).toBe(N / 4);
  // MPEG-2 sources have no measured results of their class.
  expect(r.estimated.files).toBe(N / 2);
  // It gave the loop back: the timer ran all the way through, not once at the end.
  expect(ticks).toBeGreaterThan(took / 100);
  expect(progressCalls).toBeGreaterThan(N / 200);
}, 300_000);
