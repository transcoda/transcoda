import type { JobState, Lane } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import type { EngineEvent } from '../engine/events.ts';
import { JOB_DURATION_BUCKETS, MetricsRecorder } from './recorder.ts';

const t0 = Date.parse('2026-01-01T00:00:00.000Z');

function changed(jobId: string, state: JobState, lane: Lane | null = null): EngineEvent {
  return {
    type: 'job.changed',
    jobId,
    runId: 'r',
    libraryId: 'l',
    workflowId: 'w',
    state,
    paused: false,
    progress: null,
    lane,
    currentNode: null,
    problems: [],
    reason: null,
  };
}

function slots(busy: Record<string, string | null>): EngineEvent {
  return {
    type: 'queue.changed',
    paused: false,
    lanes: { encode: null, quick: null },
    encodeSlots: Object.entries(busy).map(([id, jobId]) => ({ id, label: id, jobId })),
  };
}

function setup(
  times: Record<
    string,
    {
      startedAt: string | null;
      finishedAt: string | null;
      mediaSeconds?: number;
      sidecarsOnly?: boolean;
    }
  > = {},
) {
  let now = t0;
  const rec = new MetricsRecorder({
    now: () => new Date(now),
    jobTimes: (id) => times[id] ?? null,
    slots: () => [],
  });
  return { rec, advance: (s: number) => (now += s * 1000) };
}

describe('MetricsRecorder job durations', () => {
  it('observes a job seen running once, when it reaches a final state, by its lane and outcome', () => {
    const { rec } = setup({
      a: { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:02:00.000Z' },
    });
    rec.handle(changed('a', 'probing'));
    rec.handle(changed('a', 'encoding', 'encode'));
    rec.handle(changed('a', 'done', null));
    rec.handle(changed('a', 'done', null)); // a later update of the same finished job
    const samples = rec.jobDurations();
    expect(samples).toHaveLength(1);
    expect(samples[0]?.labels).toEqual({ lane: 'encode', outcome: 'done' });
    expect(samples[0]?.count).toBe(1);
    expect(samples[0]?.sum).toBe(120);
    const idx = JOB_DURATION_BUCKETS.findIndex((le) => 120 <= le);
    expect(samples[0]?.counts[idx]).toBe(1);
    expect(samples[0]?.counts.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('skips a job never seen unfinished (finished before start) or without a start time', () => {
    const { rec } = setup({ b: { startedAt: null, finishedAt: '2026-01-01T00:00:01.000Z' } });
    rec.handle(changed('a', 'done'));
    rec.handle(changed('b', 'queued'));
    rec.handle(changed('b', 'cancelled'));
    expect(rec.jobDurations()).toEqual([]);
  });

  it('puts a duration beyond the last bucket only in +Inf (count, not a bucket)', () => {
    const { rec } = setup({
      a: { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-03T00:00:00.000Z' },
    });
    rec.handle(changed('a', 'encoding', 'quick'));
    rec.handle(changed('a', 'failed'));
    const [s] = rec.jobDurations();
    expect(s?.labels).toEqual({ lane: 'quick', outcome: 'failed' });
    expect(s?.counts.every((c) => c === 0)).toBe(true);
    expect(s?.count).toBe(1);
  });

  it('adds the media duration of the same observed jobs, by lane and outcome', () => {
    const { rec } = setup({
      a: {
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T02:00:00.000Z',
        mediaSeconds: 7200,
      },
      b: {
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:30:00.000Z',
        mediaSeconds: 3600,
      },
      c: { startedAt: null, finishedAt: '2026-01-01T00:30:00.000Z', mediaSeconds: 999 },
      d: { startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:10.000Z' },
    });
    for (const id of ['a', 'b', 'c', 'd']) rec.handle(changed(id, 'encoding', 'encode'));
    rec.handle(changed('a', 'done'));
    rec.handle(changed('b', 'done'));
    rec.handle(changed('c', 'done')); // no duration observed: no media either
    rec.handle(changed('d', 'failed')); // never probed: observed with 0 media seconds
    expect(rec.jobMediaSeconds()).toEqual([
      { labels: { lane: 'encode', outcome: 'done' }, value: 10800 },
      { labels: { lane: 'encode', outcome: 'failed' }, value: 0 },
    ]);
    expect(rec.jobDurations().find((h) => h.labels.outcome === 'done')?.sum).toBe(9000);
  });
});

describe('MetricsRecorder: jobs that only wrote subtitle files (#366)', () => {
  it('labels them subtitles_written, so encode speed and replaced counts leave them out', () => {
    const { rec } = setup({
      a: {
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:00:20.000Z',
        mediaSeconds: 3600,
        sidecarsOnly: true,
      },
    });
    rec.handle(changed('a', 'encoding', 'encode'));
    rec.handle(changed('a', 'done'));
    expect(rec.jobMediaSeconds()).toEqual([
      { labels: { lane: 'encode', outcome: 'subtitles_written' }, value: 3600 },
    ]);
    expect(rec.jobDurations().map((h) => h.labels)).toEqual([
      { lane: 'encode', outcome: 'subtitles_written' },
    ]);
  });
});

describe('MetricsRecorder encoder busy time', () => {
  it('adds up the seconds each slot held a job, counting a slot busy now up to now', () => {
    const { rec, advance } = setup();
    rec.handle(slots({ encode: 'a', 'nvidia:1': null }));
    advance(30);
    rec.handle(slots({ encode: null, 'nvidia:1': 'b' }));
    advance(10);
    expect(rec.encoderBusy()).toEqual([
      { encoder: 'encode', busy: false, seconds: 30 },
      { encoder: 'nvidia:1', busy: true, seconds: 10 },
    ]);
    advance(5);
    rec.handle(slots({ encode: null, 'nvidia:1': 'c' })); // another job, same slot: still busy
    advance(5);
    expect(rec.encoderBusy()[1]).toEqual({ encoder: 'nvidia:1', busy: true, seconds: 20 });
  });

  it('retires a slot missing from a later snapshot at that moment', () => {
    const { rec, advance } = setup();
    rec.handle(slots({ encode: null, 'nvidia:1': 'a' }));
    advance(20);
    rec.handle(slots({ encode: null })); // the setting dropped nvidia:1 while it was busy
    advance(60);
    expect(rec.encoderBusy()).toEqual([{ encoder: 'encode', busy: false, seconds: 0 }]);
  });

  it('starts from the slots busy at start', () => {
    let now = t0;
    const rec = new MetricsRecorder({
      now: () => new Date(now),
      jobTimes: () => null,
      slots: () => [{ id: 'encode', label: 'Encode', jobId: 'a' }],
    });
    now += 7000;
    expect(rec.encoderBusy()).toEqual([{ encoder: 'encode', busy: true, seconds: 7 }]);
  });
});

describe('MetricsRecorder client errors', () => {
  it('lists every kind from the start, at 0', () => {
    const { rec } = setup();
    expect(rec.clientErrorCounts()).toEqual([
      { kind: 'error', value: 0 },
      { kind: 'rejection', value: 0 },
      { kind: 'render', value: 0 },
      { kind: 'api', value: 0 },
      { kind: 'csp', value: 0 },
    ]);
  });

  it('adds up the reported counts by kind', () => {
    const { rec } = setup();
    rec.countClientErrors('api', 3);
    rec.countClientErrors('api', 2);
    rec.countClientErrors('error', 1);
    const counts = Object.fromEntries(rec.clientErrorCounts().map((c) => [c.kind, c.value]));
    expect(counts).toMatchObject({ api: 5, error: 1, csp: 0 });
  });
});
