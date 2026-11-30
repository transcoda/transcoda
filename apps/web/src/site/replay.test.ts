import { WalkStepSchema } from '@transcoda/contract';
import { TraceEntrySchema, WorkflowGraphSchema } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import saveSpace from '../../../../examples/workflows/save-space.json';
import { buildTraceOverlay } from '../editor/trace/trace-overlay.ts';
import {
  buildFrames,
  DEMO,
  type Frame,
  illustrate,
  REPLAY,
  SITE_GRAPH,
  stillFrame,
} from './replay.ts';

const frames = buildFrames(REPLAY);
const overlay = (f: Frame) => buildTraceOverlay(REPLAY.graph, f.source, []);
/** The frames of one job: from its first step to its settled frame. */
const settled = frames.filter((f) => f.source.currentNode === null && f.source.trace.length > 0);

describe('the recorded run (replay.json)', () => {
  it('is three real jobs in the shapes jobs.get returns, on Save space as the example ships', () => {
    expect(WorkflowGraphSchema.safeParse(REPLAY.graph).success).toBe(true);
    expect(REPLAY.graph.nodes.map((n) => [n.id, n.type])).toEqual(
      saveSpace.nodes.map((n) => [n.id, n.type]),
    );
    expect(REPLAY.jobs.map((j) => j.state)).toEqual(['done', 'nothing_to_do', 'kept_original']);
    for (const job of REPLAY.jobs) {
      expect(WalkStepSchema.array().safeParse(job.path).success).toBe(true);
      expect(TraceEntrySchema.array().safeParse(job.trace).success).toBe(true);
    }
  });

  it('names the three public-domain titles and no folder of the machine it was recorded on', () => {
    expect(REPLAY.jobs.map((j) => j.title)).toEqual([
      'Night of the Living Dead (1968)',
      'Flash Gordon (1954) S01E01',
      'His Girl Friday (1940)',
    ]);
    expect(JSON.stringify(REPLAY)).not.toMatch(/\/tmp\/|\/private\/|\/Users\/|\/home\//);
  });
});

describe('illustrate', () => {
  it('swaps the display values and keeps every entry, port and phase', () => {
    const [night, , friday] = REPLAY.jobs;
    if (!night || !friday || !DEMO[0] || !DEMO[2]) throw new Error('missing job');
    const shown = illustrate(night, DEMO[0]);
    expect(shown.trace.map((e) => [e.seq, e.nodeId, e.phase, e.port])).toEqual(
      night.trace.map((e) => [e.seq, e.nodeId, e.phase, e.port]),
    );
    const reasons = shown.trace.map((e) => e.reason).join('\n');
    expect(reasons).toMatch(/video is h264 2160p, wanted hevc/);
    expect(reasons).toMatch(/saved 58%, at least 15% → yes/);
    expect(
      shown.trace.find((e) => e.nodeId === 'gate' && 'savedPercent' in e.findings)?.findings,
    ).toMatchObject({ savedPercent: 58 });
    const kept = illustrate(friday, DEMO[2])
      .trace.map((e) => e.reason)
      .join('\n');
    expect(kept).toMatch(/saved 8%, below 15% → no/);
  });
});

describe('buildFrames', () => {
  it('ends each job on its finished state; only the first saves space', () => {
    expect(settled.map((f) => f.source.jobState)).toEqual([
      'done',
      'nothing_to_do',
      'kept_original',
    ]);
    expect(settled.map((f) => f.savedGb)).toEqual([12.5, 12.5, 12.5]);
    expect(frames[0]?.savedGb).toBe(0);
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

  it('fills Render while it encodes, with its verdict only after', () => {
    const encoding = frames.filter((f) => f.progress !== null);
    expect(encoding.length).toBe(22);
    for (const f of encoding) {
      expect(f.source.jobState).toBe('encoding');
      expect(f.activity).toBe(`Encoding · ${f.progress}%`);
      expect(f.source.trace.some((e) => /encoded and verified/.test(e.reason))).toBe(false);
      expect(overlay(f).nodes.get('render')?.status).toBe('current');
    }
  });

  it('draws the paths the jobs took: Yes at Already HEVC?, No at the size gate', () => {
    const [night, flash, friday] = settled.map(overlay);
    expect(night?.nodes.get('replace')?.status).toBe('done');
    expect(flash?.nodes.get('is-hevc')?.port).toBe('pass');
    expect(flash?.nodes.get('encode')?.status).toBe('untaken');
    expect(friday?.nodes.get('gate')?.port).toBe('else');
    expect(friday?.nodes.get('replace')?.status).toBe('untaken');
  });

  it('with reduced motion, Render is one still frame per file', () => {
    expect(buildFrames(REPLAY, DEMO, true).filter((f) => f.progress !== null)).toHaveLength(2);
  });

  it('holds the last file at 60 % for the still picture, the first saving counted', () => {
    const still = frames[stillFrame(frames)];
    expect(still?.progress).toBe(60);
    expect(still?.source.currentNode?.nodeId).toBe('render');
    expect(still?.log.at(-1)?.text).toMatch(
      /His Girl Friday \(1940\)\.mkv {2}H\.264 · 1080p · 3\.20 GB$/,
    );
    expect(still?.savedGb).toBe(12.5);
  });

  it('keeps the log full: six lines from the first frame, running on across files and loops', () => {
    for (const set of [frames, buildFrames(REPLAY, DEMO, true)]) {
      for (const f of set) expect(f.log).toHaveLength(6);
      // The loop opens on the log the last frame ends with, so the wrap changes no line.
      expect(set[0]?.log).toEqual(set.at(-1)?.log);
    }
  });

  it('draws the graph without the Start here note, which the headline stands in for', () => {
    expect(SITE_GRAPH.groups?.map((g) => g.id)).toEqual(['hevc-note']);
  });
});
