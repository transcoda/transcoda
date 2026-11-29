import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProbeStream } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { probeOf } from '../../engine/testing/builders.ts';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { upsertFile } from '../repos/files.ts';
import { insertJobResult } from '../repos/jobs/jobs.ts';
import { insertTestJob, now, result, seededDb } from '../repos/jobs/testing.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

const probe = (streams: Partial<ProbeStream>[]) => JSON.stringify(probeOf(streams));
const MAIN: Partial<ProbeStream>[] = [
  { type: 'video', codec: 'mjpeg', attachedPic: true, width: 600, height: 900 },
  { type: 'video', codec: 'h264', width: 1920, height: 800, hdr: 'none' },
  { type: 'audio', codec: 'aac', language: 'eng' },
  { type: 'audio', codec: 'aac', language: 'eng' },
  { type: 'audio', codec: 'ac3', language: null },
  { type: 'subtitle', language: 'fra' },
];
const MAIN_SUMMARY = {
  video: { codec: 'h264', width: 1920, height: 800, hdr: 'none' },
  audioCodecs: ['aac', 'ac3'],
  audioLanguages: ['eng', null],
  subtitleLanguages: ['fra'],
};

const summaryOf = (db: Database, sql: string, id: string): unknown => {
  const text = db.prepare(sql).pluck().get(id) as string | null;
  if (text === null) return null;
  const s = JSON.parse(text) as Record<string, unknown[]>;
  // The lists are sets: their order is SQLite's.
  for (const k of ['audioCodecs', 'audioLanguages', 'subtitleLanguages']) {
    s[k]?.sort((a, b) => (a === null ? 1 : b === null ? -1 : String(a).localeCompare(String(b))));
  }
  return s;
};
const fileSummary = (db: Database, id: string) =>
  summaryOf(db, 'SELECT probe_summary FROM files WHERE id = ?', id);
const outputSummary = (db: Database, jobId: string) =>
  summaryOf(db, 'SELECT output_summary FROM job_results WHERE job_id = ?', jobId);

describe('migration 0025', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0025-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 24), { backupDir });
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('backfills the summary of every stored probe and output probe, NULL where none parses', () => {
    db.exec(`
      INSERT INTO workflows (id, kind, name, current_version, created_at, updated_at)
        VALUES ('w1', 'workflow', 'Shrink', 1, '${T}', '${T}');
      INSERT INTO libraries (id, name, path, created_at, updated_at)
        VALUES ('l1', 'Lib', '/media', '${T}', '${T}');
      INSERT INTO runs (id, library_id, workflow_id, workflow_version, requested_path, dry_run,
          force, created_by, created_at)
        VALUES ('r1', 'l1', 'w1', 1, '/media', 0, 0, 'u', '${T}');
      INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run,
          state, queued_at, finished_at, updated_at)
        VALUES ('j1', 'r1', 'l1', '/media/a.mkv', 'w1', 1, 0, 'done', '${T}', '${T}', '${T}');
    `);
    const addFile = (id: string, lastProbe: string | null) =>
      db
        .prepare(
          `INSERT INTO files (id, library_id, path, size_bytes, mtime_ms, ino, dev, fingerprint,
             last_probe, updated_at) VALUES (?, 'l1', ?, 1, 1, 1, 1, 'k', ?, ?)`,
        )
        .run(id, `/media/${id}.mkv`, lastProbe, T);
    addFile('main', probe(MAIN));
    addFile('none', null);
    addFile('broken', '{not json');
    addFile('old', JSON.stringify({ container: 'mkv' }));
    db.prepare(
      `INSERT INTO job_results (job_id, fingerprint, workflow_id, workflow_version, outcome,
         warnings, output_probe, created_at) VALUES ('j1', 'k', 'w1', 1, 'done', '[]', ?, ?)`,
    ).run(probe([{ type: 'video', codec: 'hevc', width: 3840, height: 2160, hdr: 'hdr10' }]), T);

    expect(migrate(db, migrations.slice(0, 25), { backupDir }).applied).toEqual([
      '0025_probe_summary',
    ]);
    expect(fileSummary(db, 'main')).toEqual(MAIN_SUMMARY);
    expect(fileSummary(db, 'none')).toBeNull();
    expect(fileSummary(db, 'broken')).toBeNull();
    expect(fileSummary(db, 'old')).toBeNull();
    expect(outputSummary(db, 'j1')).toEqual({
      video: { codec: 'hevc', width: 3840, height: 2160, hdr: 'hdr10' },
      audioCodecs: [],
      audioLanguages: [],
      subtitleLanguages: [],
    });
  });

  it('the triggers exist after all migrations', () => {
    migrate(db, migrations, { backupDir });
    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .pluck()
      .all();
    expect(triggers).toEqual(
      expect.arrayContaining([
        'files_probe_summary_insert',
        'files_probe_summary_update',
        'job_results_output_summary_insert',
        'job_results_output_summary_update',
      ]),
    );
  });
});

describe('probe summary triggers', () => {
  let db: Database;
  beforeEach(() => {
    db = seededDb();
  });

  const upsert = (lastProbe: unknown, ino = 1) =>
    upsertFile(
      db,
      {
        libraryId: 'l1',
        path: '/media/tv/a.mkv',
        fingerprint: { sizeBytes: 1, mtimeMs: 1, ino, dev: 1, nlink: 1 },
        lastProbe: lastProbe as never,
      },
      now,
    ).id;

  it('follow every write of a file’s probe', () => {
    const id = upsert(probeOf(MAIN));
    expect(fileSummary(db, id)).toEqual(MAIN_SUMMARY);
    // Queued again with the same fingerprint: the stored probe stays, and so does its summary.
    upsert(null);
    expect(fileSummary(db, id)).toEqual(MAIN_SUMMARY);
    upsert(probeOf([{ type: 'video', codec: 'av1', width: 1280, height: 720 }]));
    expect(fileSummary(db, id)).toMatchObject({ video: { codec: 'av1' }, audioCodecs: [] });
    // Another fingerprint and no probe yet: neither is known.
    upsert(null, 2);
    expect(fileSummary(db, id)).toBeNull();
    db.prepare('UPDATE files SET last_probe = ? WHERE id = ?').run(probe(MAIN), id);
    expect(fileSummary(db, id)).toEqual(MAIN_SUMMARY);
  });

  it('follow every write of a result’s output probe', () => {
    insertTestJob(db, 'j1', { state: 'done' });
    insertJobResult(db, result('j1', { outputProbe: probeOf(MAIN) as never }));
    expect(outputSummary(db, 'j1')).toEqual(MAIN_SUMMARY);
    db.prepare('UPDATE job_results SET output_probe = NULL WHERE job_id = ?').run('j1');
    expect(outputSummary(db, 'j1')).toBeNull();
  });

  it('take the main video stream: no cover art or still, a picture codec only when alone', () => {
    const videoOf = (streams: Partial<ProbeStream>[]) =>
      (fileSummary(db, upsert(probeOf(streams))) as { video: unknown }).video;
    expect(
      videoOf([
        { type: 'video', codec: 'png', width: 100, height: 100 },
        { type: 'video', codec: 'hevc', width: 1920, height: 1080, hdr: 'dolby-vision' },
      ]),
    ).toEqual({ codec: 'hevc', width: 1920, height: 1080, hdr: 'dolby-vision' });
    expect(videoOf([{ type: 'video', codec: 'mjpeg', width: 640, height: 480 }])).toMatchObject({
      codec: 'mjpeg',
    });
    expect(videoOf([{ type: 'video', codec: 'h264', imageTrack: true }])).toBeNull();
    expect(videoOf([{ type: 'video', codec: 'h264', dispositions: ['still_image'] }])).toBeNull();
    expect(videoOf([{ type: 'audio', codec: 'flac' }])).toBeNull();
  });
});
