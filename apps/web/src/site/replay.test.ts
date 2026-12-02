import { WalkStepSchema } from '@transcoda/contract';
import { TraceEntrySchema, WorkflowGraphSchema } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import saveSpace from '../../../../examples/workflows/save-space.json';
import { buildTraceOverlay } from '../editor/trace/trace-overlay.ts';
import { EXAMPLES, type Example, LIBRARIES, SAVE_SPACE } from './examples.ts';
import { buildFrames, type Frame, illustrate, siteGraph, stillFrame } from './replay.ts';

const example = (id: string): Example => {
  const found = EXAMPLES.find((e) => e.id === id);
  if (!found) throw new Error(`no example ${id}`);
  return found;
};
const framesOf = (e: Example) => buildFrames(e.run, e.demos);
/** The frames that end a job: the finished job, nothing current. */
const settledOf = (frames: Frame[]) =>
  frames.filter((f) => f.source.currentNode === null && f.source.trace.length > 0);
const overlayOf = (e: Example) => (f: Frame) => buildTraceOverlay(e.run.graph, f.source, []);

const SAVE = example('save-space');
const TIDY = example('tidy-tracks');
const EMBED = example('embed-subtitles');
const DAMAGE = example('check-for-damage');
const frames = framesOf(SAVE);
const settled = settledOf(frames);

describe('the recorded runs (replay.json)', () => {
  it('has the four examples, in the order the hero plays them', () => {
    expect(EXAMPLES.map((e) => e.name)).toEqual([
      'Save space',
      'Tidy tracks',
      'Embed subtitles',
      'Check for damage',
    ]);
  });

  it('is three real jobs per example, in the shapes jobs.get returns', () => {
    for (const e of EXAMPLES) {
      expect(WorkflowGraphSchema.safeParse(e.run.graph).success).toBe(true);
      expect(e.run.jobs).toHaveLength(3);
      expect(e.demos).toHaveLength(3);
      for (const job of e.run.jobs) {
        expect(WalkStepSchema.array().safeParse(job.path).success).toBe(true);
        expect(TraceEntrySchema.array().safeParse(job.trace).success).toBe(true);
      }
    }
  });

  it('runs Save space as the example ships (from a Library input), and only core nodes', () => {
    const asShown = (type: string) => (type === 'core:input-manual' ? 'core:input-library' : type);
    expect(SAVE.run.graph.nodes.map((n) => [n.id, n.type])).toEqual(
      saveSpace.nodes.map((n) => [n.id, asShown(n.type)]),
    );
    for (const e of EXAMPLES) {
      for (const n of e.run.graph.nodes) expect(n.type).toMatch(/^core:/);
    }
  });

  it('ends each job as the site tells it', () => {
    expect(EXAMPLES.map((e) => e.run.jobs.map((j) => j.state))).toEqual([
      ['done', 'nothing_to_do', 'kept_original'],
      ['done', 'done', 'nothing_to_do'],
      ['done', 'nothing_to_do', 'done'],
      ['nothing_to_do', 'kept_original', 'nothing_to_do'],
    ]);
  });

  it('names public-domain titles, the log names the files recorded, and no machine folder or address', () => {
    expect(EXAMPLES.flatMap((e) => e.run.jobs.map((j) => j.title))).toEqual([
      'Night of the Living Dead (1968)',
      'Flash Gordon (1954) S01E01',
      'His Girl Friday (1940)',
      'The General (1926)',
      'Detour (1945)',
      'Nosferatu (1922)',
      'Plan 9 from Outer Space (1957)',
      'Charade (1963)',
      'The Lost World (1925)',
      'Flash Gordon (1954) S01E02',
      'Flash Gordon (1954) S01E03',
      'Flash Gordon (1954) S01E04',
    ]);
    for (const e of EXAMPLES) {
      expect(e.demos.map((d) => d.file)).toEqual(e.run.jobs.map((j) => `${j.title}.mkv`));
      const text = JSON.stringify(e.run);
      expect(text).not.toMatch(/\/tmp\/|\/private\/|\/Users\/|\/home\//);
      expect(text).not.toMatch(/127\.0\.0\.1|localhost/);
    }
  });
});

describe('what the site counts matches the recorded traces', () => {
  it('Tidy tracks: the tracks Keep languages and Remove duplicate audio dropped', () => {
    const droppedBy = (job: (typeof TIDY.run.jobs)[number], nodeId: string) =>
      job.trace.find((e) => e.nodeId === nodeId)?.changes?.dropped.length ?? 0;
    const removed = TIDY.run.jobs.map(
      (job) => droppedBy(job, 'languages') + droppedBy(job, 'duplicates'),
    );
    expect(removed).toEqual([9, 1, 0]);
    expect(TIDY.demos.map((d) => d.counts)).toEqual(removed);
  });

  it('Embed subtitles: the files embedded', () => {
    const embedded = EMBED.run.jobs.map((job) => {
      const list = job.trace.find((e) => e.nodeId === 'embed')?.findings.embedded;
      return Array.isArray(list) ? list.length : 0;
    });
    expect(embedded).toEqual([2, 0, 3]);
    expect(EMBED.demos.map((d) => d.counts)).toEqual(embedded);
  });

  it('Check for damage: the files Check source sent to Damaged', () => {
    const damaged = DAMAGE.run.jobs.map((job) =>
      job.trace.some((e) => e.nodeId === 'check' && e.port === 'damaged') ? 1 : 0,
    );
    expect(damaged).toEqual([0, 1, 0]);
    expect(DAMAGE.demos.map((d) => d.counts)).toEqual(damaged);
  });
});

describe('illustrate', () => {
  it('swaps the display values and keeps every entry, port and phase', () => {
    const [night, , friday] = SAVE.run.jobs;
    if (!night || !friday || !SAVE_SPACE[0] || !SAVE_SPACE[2]) throw new Error('missing job');
    const shown = illustrate(night, SAVE_SPACE[0]);
    expect(shown.trace.map((e) => [e.seq, e.nodeId, e.phase, e.port])).toEqual(
      night.trace.map((e) => [e.seq, e.nodeId, e.phase, e.port]),
    );
    const reasons = shown.trace.map((e) => e.reason).join('\n');
    expect(reasons).toMatch(/video is h264 2160p, wanted hevc/);
    expect(reasons).toMatch(/saved 58%, at least 15% → yes/);
    expect(
      shown.trace.find((e) => e.nodeId === 'gate' && 'savedPercent' in e.findings)?.findings,
    ).toMatchObject({ savedPercent: 58 });
    const kept = illustrate(friday, SAVE_SPACE[2])
      .trace.map((e) => e.reason)
      .join('\n');
    expect(kept).toMatch(/saved 8%, below 15% → no/);
  });

  it('leaves a job without display values as recorded', () => {
    const [general] = TIDY.run.jobs;
    if (!general || !TIDY.demos[0]) throw new Error('missing job');
    expect(illustrate(general, TIDY.demos[0])).toBe(general);
  });
});

describe('buildFrames', () => {
  it('ends each job on its finished state; only the first saves space', () => {
    expect(settled.map((f) => f.source.jobState)).toEqual([
      'done',
      'nothing_to_do',
      'kept_original',
    ]);
    expect(settled.map((f) => f.count)).toEqual([12.5, 12.5, 12.5]);
    expect(frames[0]?.count).toBe(0);
  });

  it('counts each example up as its files finish', () => {
    expect(settledOf(framesOf(TIDY)).map((f) => f.count)).toEqual([9, 10, 10]);
    expect(settledOf(framesOf(EMBED)).map((f) => f.count)).toEqual([2, 2, 5]);
    expect(settledOf(framesOf(DAMAGE)).map((f) => f.count)).toEqual([0, 1, 1]);
  });

  it('walks one step at a time, the job at the newest step', () => {
    const night = frames.slice(1, frames.indexOf(settled[0] as Frame));
    const at = night.map((f) => f.source.currentNode?.nodeId);
    expect([...new Set(at)]).toEqual([
      'input',
      'is-hevc',
      'encode',
      'audio',
      'render',
      'gate',
      'replace',
    ]);
    for (const f of night) {
      expect(f.source.steps.at(-1)?.nodeId).toBe(f.source.currentNode?.nodeId);
    }
  });

  it('fills Render from 0 to 100 % over seconds, with its verdict only after', () => {
    const encoding = frames.filter((f) => f.progress !== null);
    // Two encodes, 0 to 100 in steps of 5.
    expect(encoding.map((f) => f.progress)).toEqual(
      [0, 1].flatMap(() => Array.from({ length: 21 }, (_, k) => k * 5)),
    );
    const seconds = encoding.slice(0, 21).reduce((sum, f) => sum + f.ms, 0) / 1000;
    expect(seconds).toBeGreaterThanOrEqual(3);
    for (const f of encoding) {
      expect(f.source.jobState).toBe('encoding');
      expect(f.activity).toBe(`Encoding · ${f.progress}%`);
      expect(f.source.trace.some((e) => /encoded and verified/.test(e.reason))).toBe(false);
      expect(overlayOf(SAVE)(f).nodes.get('render')?.status).toBe('current');
    }
  });

  it('fills Check source while it reads the file, with its verdict only after', () => {
    const reading = framesOf(DAMAGE).filter((f) => f.progress !== null);
    expect(reading).toHaveLength(3 * 21);
    for (const f of reading) {
      expect(f.source.currentNode?.nodeId).toBe('check');
      expect(f.activity).toBe('Verifying · checking the source');
      expect(f.source.trace.some((e) => e.nodeId === 'check')).toBe(false);
      // Nor is an output lit before the verdict.
      expect(f.source.steps.at(-1)?.port).toBeNull();
    }
  });

  it('shows Check source’s verdict right after the read, before the job moves on', () => {
    const run = framesOf(DAMAGE);
    const ends = run.flatMap((f, i) => (f.progress === 100 ? [i] : []));
    const verdicts = ends.map((i) => run[i + 1]);
    expect(verdicts.map((f) => f?.source.trace.find((e) => e.nodeId === 'check')?.port)).toEqual([
      'ok',
      'damaged',
      'ok',
    ]);
    expect(verdicts.map((f) => f?.source.currentNode?.nodeId)).toEqual(['check', 'check', 'check']);
    expect(overlayOf(DAMAGE)(verdicts[1] as Frame).nodes.get('notify')?.status).not.toBe('done');
  });

  it('ends a job with nothing to do once it is planned: no Render or Replace original runs', () => {
    for (const e of [TIDY, EMBED]) {
      const run = framesOf(e);
      const noop = e.run.jobs.findIndex((j) => j.state === 'nothing_to_do');
      const start = run.findIndex((f) => f.log.at(-1)?.text.includes(e.demos[noop]?.file ?? '?'));
      const ownFrames = run.slice(start, run.indexOf(settledOf(run)[noop] as Frame));
      expect(ownFrames.length).toBeGreaterThan(1);
      const at = new Set(ownFrames.map((f) => f.source.currentNode?.nodeId));
      expect(at.has('render')).toBe(false);
      expect(at.has('replace')).toBe(false);
      expect(ownFrames.some((f) => f.progress !== null)).toBe(false);
    }
  });

  it('draws the paths the jobs took', () => {
    const [night, flash, friday] = settled.map(overlayOf(SAVE));
    expect(night?.nodes.get('replace')?.status).toBe('done');
    expect(flash?.nodes.get('is-hevc')?.port).toBe('pass');
    expect(flash?.nodes.get('encode')?.status).toBe('untaken');
    expect(friday?.nodes.get('gate')?.port).toBe('else');
    expect(friday?.nodes.get('replace')?.status).toBe('untaken');
    const [, damaged, clean] = settledOf(framesOf(DAMAGE)).map(overlayOf(DAMAGE));
    expect(damaged?.nodes.get('check')?.port).toBe('damaged');
    expect(damaged?.nodes.get('notify')?.status).toBe('done');
    expect(clean?.nodes.get('notify')?.status).toBe('untaken');
  });

  it('logs each file, the steps that say something and the outcome, from an empty log', () => {
    expect(frames[0]?.log).toEqual([]);
    expect(
      framesOf(TIDY)
        .at(-1)
        ?.log.map((l) => l.text.trim()),
    ).toEqual([
      'replaced · 9 tracks removed · English is the default',
      '› Detour (1945).mkv  2 audio · 1 subtitle · 4.20 GB',
      'duplicates removed a second English track',
      'replaced · 1 track removed',
      '› Nosferatu (1922).mkv  1 audio · 1 subtitle · 2.60 GB',
      'already tidy · left alone',
    ]);
    for (const e of EXAMPLES) {
      for (const f of framesOf(e)) expect(f.log.length).toBeLessThanOrEqual(6);
      const last = framesOf(e).at(-1);
      expect(last?.log.at(-1)?.text.trim()).toBe(e.demos.at(-1)?.end);
    }
  });

  it('times the tab’s ring: from the first frame to the last, ending full', () => {
    for (const e of EXAMPLES) {
      const run = framesOf(e);
      const through = run.map((f) => f.through);
      expect(through).toEqual([...through].sort((a, b) => a - b));
      expect(through.at(-1)).toBe(1);
    }
  });

  it('starts every example from a Library input naming its library', () => {
    for (const e of EXAMPLES) {
      const triggers = e.run.graph.nodes.filter((n) => n.type.startsWith('core:input-'));
      expect(triggers.map((n) => n.type)).toEqual(['core:input-library']);
      const [trigger] = triggers;
      if (!trigger) throw new Error('no trigger');
      expect(trigger.settings).toEqual({ libraryId: expect.any(String) });
      expect(LIBRARIES.map((l) => l.id)).toContain(
        (trigger.settings as { libraryId: string }).libraryId,
      );
      const starts = e.run.jobs.map((j) => j.trace.find((t) => t.nodeId === trigger.id));
      expect(starts.map((t) => t?.reason)).toEqual(e.run.jobs.map(() => 'start: Library input'));
    }
  });

  it('holds the last file at 60 % for the still picture, the first saving counted', () => {
    const still = frames[stillFrame(frames)];
    expect(still?.progress).toBe(60);
    expect(still?.source.currentNode?.nodeId).toBe('render');
    expect(still?.log.at(-1)?.text).toMatch(
      /His Girl Friday \(1940\)\.mkv {2}H\.264 · 1080p · 3\.20 GB$/,
    );
    expect(still?.count).toBe(12.5);
  });

  it('draws Save space without the Start here note, which the headline stands in for', () => {
    expect(siteGraph(SAVE.run.graph).groups?.map((g) => g.id)).toEqual(['hevc-note']);
  });
});
