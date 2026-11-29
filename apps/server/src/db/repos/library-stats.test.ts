import type { ProbeStream } from '@transcoda/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { probeOf } from '../../engine/testing/builders.ts';
import type { Database } from '../open.ts';
import { upsertFile } from './files.ts';
import { insertJobResult } from './jobs/jobs.ts';
import { insertTestJob, now, result, seededDb } from './jobs/testing.ts';
import { insertLibrary } from './libraries.ts';
import { libraryStats, resolutionClass } from './library-stats.ts';
import { insertRestore } from './restores.ts';

let db: Database;

beforeEach(() => {
  db = seededDb();
});

const video = (s: Partial<ProbeStream> = {}): Partial<ProbeStream> => ({
  type: 'video',
  codec: 'h264',
  width: 1920,
  height: 1080,
  ...s,
});
const audio = (codec: string, language: string | null): Partial<ProbeStream> => ({
  type: 'audio',
  codec,
  language,
});
const sub = (language: string | null): Partial<ProbeStream> => ({ type: 'subtitle', language });

let n = 0;
/** A present file of l1 with a done job, read as `streams` (null: never read); its id. */
function file(
  streams: Partial<ProbeStream>[] | null,
  size: number,
  o: { libraryId?: string; probe?: unknown; jobs?: boolean } = {},
): string {
  n += 1;
  const row = upsertFile(
    db,
    {
      libraryId: o.libraryId ?? 'l1',
      path: `/media/tv/f${n}.mkv`,
      fingerprint: { sizeBytes: size, mtimeMs: 1, ino: n, dev: 1, nlink: 1 },
      lastProbe: (o.probe ?? (streams ? probeOf(streams) : null)) as never,
    },
    now,
  );
  if (o.jobs !== false) {
    insertTestJob(db, `j${n}`, { fileId: row.id, path: row.path, state: 'done' });
  }
  return row.id;
}

const stats = () => libraryStats(db, 'l1');

it('resolutionClass takes the largest class either side reaches', () => {
  expect(resolutionClass(3840, 2160)).toBe('2160p');
  expect(resolutionClass(4096, 1716)).toBe('2160p');
  expect(resolutionClass(2560, 1440)).toBe('1440p');
  expect(resolutionClass(1920, 800)).toBe('1080p');
  expect(resolutionClass(1440, 1080)).toBe('1080p');
  expect(resolutionClass(1280, 720)).toBe('720p');
  expect(resolutionClass(960, 720)).toBe('720p');
  expect(resolutionClass(720, 576)).toBe('sd');
  expect(resolutionClass(null, 480)).toBe('sd');
  expect(resolutionClass(null, null)).toBeNull();
});

describe('libraryStats', () => {
  it('counts the present files with a job at their size now', () => {
    file([video()], 1000);
    file([video()], 500);
    const gone = file([video()], 7000);
    db.prepare("UPDATE files SET gone_at = '2026-01-02' WHERE id = ?").run(gone);
    file([video()], 9000, { jobs: false });
    expect(stats().total).toEqual({ files: 2, bytes: 1500 });
  });

  it('never counts another library’s files', () => {
    insertLibrary(
      db,
      { id: 'l2', name: 'M', path: '/media/m', recycleFolder: null, processHardlinked: false },
      now,
    );
    file([video()], 1000);
    file([video({ codec: 'av1' })], 3000, { libraryId: 'l2' });
    const s = stats();
    expect(s.total.files).toBe(1);
    expect(s.video.codecs).toEqual([{ key: 'h264', files: 1, bytes: 1000 }]);
  });

  it('breaks down the main video stream by codec, resolution and HDR, most files first', () => {
    file([video({ codec: 'hevc', width: 3840, height: 2160, hdr: 'hdr10' })], 4000);
    file([video({ codec: 'hevc', width: 3840, height: 1600, hdr: 'dolby-vision' })], 3000);
    file([video({ width: 1920, height: 800 })], 1000);
    file([video({ width: 1440, height: 1080 })], 900);
    file([video({ width: 1280, height: 534 })], 500);
    file([video({ codec: 'mpeg2video', width: 720, height: 576 })], 400);
    file([video({ width: null, height: null })], 100);
    const s = stats();
    expect(s.video.codecs).toEqual([
      { key: 'h264', files: 4, bytes: 2500 },
      { key: 'hevc', files: 2, bytes: 7000 },
      { key: 'mpeg2video', files: 1, bytes: 400 },
    ]);
    expect(s.video.resolutions).toEqual([
      { key: '2160p', files: 2, bytes: 7000 },
      { key: '1080p', files: 2, bytes: 1900 },
      { key: '720p', files: 1, bytes: 500 },
      { key: 'sd', files: 1, bytes: 400 },
      { key: null, files: 1, bytes: 100 },
    ]);
    expect(s.video.hdr).toEqual([
      { key: 'none', files: 5, bytes: 2900 },
      { key: 'hdr10', files: 1, bytes: 4000 },
      { key: 'dolby-vision', files: 1, bytes: 3000 },
    ]);
  });

  it('skips cover art and stills for the main video stream', () => {
    file(
      [
        video({ codec: 'mjpeg', attachedPic: true, width: 600, height: 900 }),
        video({ codec: 'png', width: 1000, height: 1500 }),
        video({ codec: 'hevc' }),
      ],
      1000,
    );
    file([video({ codec: 'mjpeg', width: 640, height: 480 })], 200);
    file([video({ codec: 'h264', dispositions: ['still_image'] }), audio('flac', 'eng')], 50);
    const s = stats();
    expect(s.video.codecs).toEqual([
      { key: 'hevc', files: 1, bytes: 1000 },
      { key: 'mjpeg', files: 1, bytes: 200 },
    ]);
    expect(s.video.none).toEqual({ files: 1, bytes: 50 });
  });

  it('counts a file once under each audio codec and language it has, and files without any', () => {
    file([video(), audio('aac', 'eng'), audio('aac', 'eng'), audio('ac3', 'deu')], 1000);
    file([video(), audio('aac', null), sub('eng'), sub('eng'), sub('fra')], 300);
    file([video()], 20);
    const s = stats();
    expect(s.audio.codecs).toEqual([
      { key: 'aac', files: 2, bytes: 1300 },
      { key: 'ac3', files: 1, bytes: 1000 },
    ]);
    expect(s.audio.languages).toEqual([
      { key: 'deu', files: 1, bytes: 1000 },
      { key: 'eng', files: 1, bytes: 1000 },
      { key: null, files: 1, bytes: 300 },
    ]);
    expect(s.audio.none).toEqual({ files: 1, bytes: 20 });
    expect(s.subtitles.languages).toEqual([
      { key: 'eng', files: 1, bytes: 300 },
      { key: 'fra', files: 1, bytes: 300 },
    ]);
    expect(s.subtitles.none).toEqual({ files: 2, bytes: 1020 });
  });

  it('keeps files without a probe, or with one that does not parse, apart as unread', () => {
    file([video()], 1000);
    file(null, 200);
    file(null, 30, { probe: { container: 'mkv' } });
    const broken = file([video()], 4);
    db.prepare("UPDATE files SET last_probe = '{not json' WHERE id = ?").run(broken);
    const s = stats();
    expect(s.total).toEqual({ files: 4, bytes: 1234 });
    expect(s.unread).toEqual({ files: 3, bytes: 234 });
    expect(s.video.codecs).toEqual([{ key: 'h264', files: 1, bytes: 1000 }]);
    expect(s.video.none).toEqual({ files: 0, bytes: 0 });
  });

  it('reads a replaced file by its output probe and size, and sums what replacing saved', () => {
    const id = file([video({ codec: 'h264' }), audio('dts', 'eng')], 1000);
    const fingerprint = db.prepare('SELECT fingerprint FROM files WHERE id = ?').pluck().get(id);
    insertJobResult(
      db,
      result(`j${n}`, {
        fingerprint: fingerprint as string,
        beforeBytes: 1000,
        afterBytes: 400,
        outputProbe: probeOf([video({ codec: 'hevc' }), audio('eac3', 'eng')]) as never,
      }),
    );
    file([video()], 50);
    let s = stats();
    expect(s.total).toEqual({ files: 2, bytes: 450 });
    expect(s.replaced).toEqual({ files: 1, savedBytes: 600 });
    expect(s.video.codecs).toEqual([
      { key: 'hevc', files: 1, bytes: 400 },
      { key: 'h264', files: 1, bytes: 50 },
    ]);
    expect(s.audio.codecs.map((b) => b.key)).toEqual(['eac3']);

    // Restored: the original is back.
    insertRestore(db, {
      id: 'x1',
      jobId: `j${n - 1}`,
      restoredAt: now.toISOString(),
      restoredBy: 'u',
      sidecarPaths: [],
    });
    s = stats();
    expect(s.replaced).toEqual({ files: 0, savedBytes: 0 });
    expect(s.video.codecs).toEqual([{ key: 'h264', files: 2, bytes: 1050 }]);
  });

  it('is all zeros for an empty or unknown library', () => {
    expect(libraryStats(db, 'nope')).toEqual({
      total: { files: 0, bytes: 0 },
      unread: { files: 0, bytes: 0 },
      replaced: { files: 0, savedBytes: 0 },
      video: { codecs: [], resolutions: [], hdr: [], none: { files: 0, bytes: 0 } },
      audio: { codecs: [], languages: [], none: { files: 0, bytes: 0 } },
      subtitles: { languages: [], none: { files: 0, bytes: 0 } },
    });
  });
});

/** An ffprobe-like `raw` of about 8 kB, as a real file's stored probe carries. */
function rawOf(streams: number): unknown {
  return {
    streams: Array.from({ length: streams }, (_, i) => ({
      index: i,
      codec_name: 'hevc',
      codec_long_name: 'H.265 / HEVC (High Efficiency Video Coding)',
      profile: 'Main 10',
      codec_type: i === 0 ? 'video' : 'audio',
      codec_tag_string: '[0][0][0][0]',
      disposition: { default: 1, dub: 0, original: 0, comment: 0, lyrics: 0, karaoke: 0 },
      tags: {
        language: 'eng',
        BPS: '2345678',
        DURATION: '00:42:13.000000000',
        NUMBER_OF_FRAMES: '60000',
        NUMBER_OF_BYTES: '987654321',
        _STATISTICS_WRITING_APP: 'mkvmerge v80.0 64-bit',
        _STATISTICS_TAGS: 'BPS DURATION NUMBER_OF_FRAMES NUMBER_OF_BYTES',
      },
    })),
    format: { filename: '/media/tv/x.mkv', nb_streams: streams, tags: { title: 'x'.repeat(200) } },
  };
}

// Measured once on a laptop: about 130 ms for the breakdown of 50,000 files with eight streams and
// a 7 kB stored probe each; parsing the stored probes themselves instead took about 6 s. The test
// runs 20,000 to keep `pnpm test` quick, and has no wall-clock bound (CI machines vary).
it('stays fast at 20,000 files: it reads the stored summaries, never the probes', () => {
  const N = 20_000;
  const codecs = ['h264', 'hevc', 'av1', 'mpeg4'];
  db.transaction(() => {
    for (let i = 0; i < N; i++) {
      const streams = [
        video({
          codec: codecs[i % 4] ?? 'h264',
          width: [3840, 1920, 1280, 720][i % 4] ?? null,
          height: [2160, 1080, 720, 480][i % 4] ?? null,
        }),
        audio('aac', 'eng'),
        audio(i % 3 === 0 ? 'ac3' : 'eac3', 'deu'),
        ...['eng', 'deu', 'fra', 'spa', 'ita'].map((l) => sub(l)),
      ];
      file(null, 1000 + i, { probe: { ...probeOf(streams), raw: rawOf(streams.length) } });
    }
  })();
  const seen: string[] = [];
  const realPrepare = db.prepare.bind(db);
  const prepare = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    seen.push(sql);
    return realPrepare(sql);
  });
  const s = stats();
  prepare.mockRestore();
  expect(s.total.files).toBe(N);
  expect(s.video.codecs.map((b) => b.files)).toEqual([N / 4, N / 4, N / 4, N / 4]);
  expect(s.video.resolutions.map((b) => b.key)).toEqual(['2160p', '1080p', '720p', 'sd']);
  expect(s.audio.codecs).toHaveLength(3);
  expect(s.subtitles.languages).toHaveLength(5);
  expect(seen.join('\n')).not.toMatch(/last_probe|output_probe/);
}, 120_000);
