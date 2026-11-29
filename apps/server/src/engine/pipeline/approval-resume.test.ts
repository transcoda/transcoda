import type { JsonValue } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../db/open.ts';
import {
  findJob,
  insertApproval,
  type JobRow,
  setApprovalResume,
  updateJob,
} from '../../db/repos/jobs/jobs.ts';
import { insertTestJob, now, seededDb } from '../../db/repos/jobs/testing.ts';
import { probeOf } from '../testing/builders.ts';
import { type ParkedJob, preparedFromParked, readParkedJob } from './approval-resume.ts';
import { PipelineCore } from './core.ts';
import type { PipelineDeps } from './types.ts';

const TC = '/data/transcode';

let db: Database;
let core: PipelineCore;
let job: JobRow;
beforeEach(() => {
  db = seededDb();
  core = new PipelineCore({
    db,
    config: { transcodeDir: TC, configDir: '/data/config' },
  } as unknown as PipelineDeps);
  insertTestJob(db, 'j', { state: 'verifying' });
  updateJob(db, 'j', { walkPath: [{ workflowPath: [], nodeId: 'ap', port: 'waiting' }] }, now);
  job = findJob(db, 'j') as JobRow;
  insertApproval(db, {
    jobId: 'j',
    nodeId: 'ap',
    parkedAt: now.toISOString(),
    expiresAt: now.toISOString(),
    beforeBytes: 1000,
    afterBytes: 600,
    plan: null,
    outputProbe: null,
  });
});
afterEach(() => {
  db.close();
});

/** A snapshot as the pipeline keeps it: a model of one video stream, parked at action 0. */
function snapshot(extra: Partial<Record<keyof ParkedJob, unknown>> = {}): Record<string, unknown> {
  const stream = { sourceIndex: 0, type: 'video', keep: true, mode: 'convert', codec: 'h264' };
  return {
    version: 1,
    actionIndex: 0,
    realPath: '/media/Show/a.mkv',
    library: { id: 'l1', path: '/media' },
    fp: { sizeBytes: 1000, mtimeMs: 1, ino: 2, dev: 3, nlink: 1 },
    probe: probeOf([{ type: 'video', codec: 'hevc' }], { sizeBytes: 1000 }),
    model: { container: 'mkv', streams: [stream] },
    asBuilt: { container: 'mkv', streams: [stream] },
    autoStreams: [0],
    actions: [
      { kind: 'approval', expireAfterDays: 7, nodeId: 'ap', workflowPath: [] },
      { kind: 'replace' },
    ],
    gates: [],
    renderNodeId: 'render-1',
    writes: true,
    plan: { rewrite: true, streams: [] },
    planNotes: { originalLanguage: null, notes: ['default flag set'] },
    outputPath: `${TC}/j/out.mkv`,
    coverFiles: [[2, `${TC}/j/cover-2.jpg`]],
    extraInputFiles: [],
    args: ['-i', 'x'],
    command: 'ffmpeg -i x',
    estimatedBytes: 700,
    warnings: ['owner would change'],
    outputProbe: probeOf([{ type: 'video', codec: 'h264' }], { sizeBytes: 600 }),
    trackChanges: null,
    sourceHash: 'abc',
    nodeProblems: [
      { workflowPath: [], nodeId: 'wn', severity: 'warning', message: 'answered 500' },
    ],
    ...extra,
  };
}

const store = (v: unknown) => setApprovalResume(db, 'j', v as JsonValue);

describe('readParkedJob', () => {
  it('reads a snapshot the pipeline kept', () => {
    store(snapshot());
    const r = readParkedJob(core, job);
    expect(r.ok).toBe(true);
    expect(r.ok && r.parked.outputPath).toBe(`${TC}/j/out.mkv`);
  });

  it.each([
    ['no snapshot', null, 'nothing was kept to pick it up again'],
    [
      'a snapshot of another version',
      snapshot({ version: 2 }),
      'what was kept of it cannot be read',
    ],
    [
      'a snapshot missing a part',
      snapshot({ actions: 'nope' }),
      'what was kept of it cannot be read',
    ],
    [
      'an output outside the job’s temp dir',
      snapshot({ outputPath: `${TC}/other/out.mkv` }),
      'what was kept of it names another folder',
    ],
    [
      'no Approval where it parked',
      snapshot({ actionIndex: 1 }),
      'what was kept of it names no Approval step',
    ],
  ])('refuses %s', (_, value, reason) => {
    store(value);
    expect(readParkedJob(core, job)).toEqual({ ok: false, reason });
  });

  it('refuses a cell that is not JSON', () => {
    db.prepare(`UPDATE job_approvals SET resume = '{not json' WHERE job_id = 'j'`).run();
    expect(readParkedJob(core, job)).toEqual({
      ok: false,
      reason: 'nothing was kept to pick it up again',
    });
  });
});

describe('preparedFromParked', () => {
  it('gives the job back as it was at its Approval, with its walk from the row', () => {
    store(snapshot());
    const r = readParkedJob(core, job);
    if (!r.ok) throw new Error(r.reason);
    const p = preparedFromParked(core, job, r.parked);
    expect(p).toMatchObject({
      realPath: '/media/Show/a.mkv',
      tempDir: `${TC}/j`,
      outputPath: `${TC}/j/out.mkv`,
      logPath: '/data/config/logs/jobs/j.attempt-1.log',
      runningNode: { nodeId: 'ap', workflowPath: [] },
      walkPath: [{ workflowPath: [], nodeId: 'ap', port: 'waiting' }],
      warnings: ['owner would change'],
      written: null,
      damaged: null,
    });
    expect(p.autoStreams).toEqual(new Set([0]));
    expect(p.coverFiles).toEqual(new Map([[2, `${TC}/j/cover-2.jpg`]]));
    expect(core.sourceHashes.get('j')).toBe('abc');
    expect(core.nodeProblems.get('j')).toEqual([
      { workflowPath: [], nodeId: 'wn', severity: 'warning', message: 'answered 500' },
    ]);
    expect(p.planNotes).toEqual({ originalLanguage: null, notes: ['default flag set'] });
  });
});
