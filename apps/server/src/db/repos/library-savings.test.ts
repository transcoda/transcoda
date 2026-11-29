import type { JsonValue } from '@transcoda/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { probeOf } from '../../engine/testing/builders.ts';
import type { Database } from '../open.ts';
import { upsertFile } from './files.ts';
import { insertJobResult, setJobProbe } from './jobs/jobs.ts';
import { insertTestJob, now, result, seededDb } from './jobs/testing.ts';
import { listMeasuredResults, listSavingsFileIds, readSavingsFiles } from './library-savings.ts';

let db: Database;

beforeEach(() => {
  db = seededDb();
});

let n = 0;
/** A file of l1 at `size`, read as H.264, with a job in `state`; its id and fingerprint. */
function file(size: number, state: 'done' | 'dry_run' = 'dry_run', job = true) {
  n += 1;
  const row = upsertFile(
    db,
    {
      libraryId: 'l1',
      path: `/media/tv/f${n}.mkv`,
      fingerprint: { sizeBytes: size, mtimeMs: 1, ino: n, dev: 1, nlink: 1 },
      lastProbe: probeOf([{ type: 'video', codec: 'h264' }]) as unknown as JsonValue,
    },
    now,
  );
  if (job) insertTestJob(db, `j${n}`, { fileId: row.id, path: row.path, state });
  return { id: row.id, fingerprint: row.fingerprint, job: `j${n}` };
}

const all = () => readSavingsFiles(db, listSavingsFileIds(db, 'l1'));

describe('readSavingsFiles', () => {
  it('reads the listed files with their probe and size now', () => {
    file(1000);
    const gone = file(2000);
    db.prepare("UPDATE files SET gone_at = '2026-01-02' WHERE id = ?").run(gone.id);
    file(3000, 'dry_run', false);
    const rows = all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sizeBytes: 1000, mtimeMs: 1 });
    expect(JSON.parse(rows[0]?.probe ?? 'null').streams[0].codec).toBe('h264');
  });

  it('reads a replaced file by its output probe and size', () => {
    const f = file(1000, 'done');
    const output = { ...probeOf([{ type: 'video', codec: 'hevc' }]), raw: undefined };
    insertJobResult(
      db,
      result(f.job, {
        fingerprint: f.fingerprint,
        beforeBytes: 1000,
        afterBytes: 400,
        outputProbe: output as unknown as JsonValue,
      }),
    );
    const [row] = all();
    expect(row?.sizeBytes).toBe(400);
    expect(JSON.parse(row?.probe ?? 'null').streams[0].codec).toBe('hevc');
  });

  it('reads nothing for no row ids', () => {
    expect(readSavingsFiles(db, [])).toEqual([]);
  });
});

describe('listMeasuredResults', () => {
  /** A finished job with a stored source probe and a measured result. */
  function measured(
    id: string,
    o: { outcome?: string; reason?: string; testEncode?: boolean; after?: number | null } = {},
  ) {
    const outcome = (o.outcome ?? 'done') as 'done';
    insertTestJob(db, id, {
      state: outcome,
      ...(o.reason ? { reason: o.reason } : {}),
      ...(o.testEncode ? { dryRun: true, testEncode: true } : {}),
    });
    setJobProbe(db, id, probeOf([{ type: 'video', codec: 'h264', width: 1920 }]) as never);
    insertJobResult(
      db,
      result(id, {
        outcome,
        beforeBytes: 1000,
        afterBytes: o.after === undefined ? 500 : o.after,
        command: 'ffmpeg -c:0 libx265',
      }),
    );
  }

  it('reads measured encodes with their source summary, newest first', () => {
    measured('a');
    measured('b', { outcome: 'kept_original', reason: 'saved only 2.0%, below 20%' });
    measured('c', { outcome: 'dry_run', testEncode: true });
    const rows = listMeasuredResults(db, 10);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ beforeBytes: 1000, afterBytes: 500 });
    expect(JSON.parse(rows[0]?.sourceSummary ?? 'null').video).toMatchObject({
      codec: 'h264',
      width: 1920,
    });
    expect(listMeasuredResults(db, 2)).toHaveLength(2);
  });

  it('leaves out plan-only dry runs, unmeasured results and track-changes writes', () => {
    measured('plan', { outcome: 'dry_run' });
    measured('none', { after: null });
    measured('tracks', { reason: 'saved only 1.0%, below 20% → wrote track changes' });
    measured('failed', { outcome: 'failed' });
    // A job that only wrote subtitle files kept its video (#366).
    measured('subs', { after: 1000 });
    db.prepare(`UPDATE job_results SET plan = '{"sidecarsOnly":true}' WHERE job_id = 'subs'`).run();
    expect(listMeasuredResults(db, 10)).toEqual([]);
  });
});
