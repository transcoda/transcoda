import {
  type LibraryStatsOutput,
  RESOLUTION_CLASSES,
  type StatBucket,
  type StatCount,
} from '@transcoda/contract';
import type { Database } from '../open.ts';
import { replacedSql } from './library-files.ts';

type ResolutionClass = (typeof RESOLUTION_CLASSES)[number];

/**
 * The resolution class of a video `width`×`height`: the largest class either side reaches, so a
 * cinemascope 1920×800 is 1080p by its width and a 1440×1080 anamorphic one by its height. Null
 * when the probe has neither.
 */
export function resolutionClass(
  width: number | null,
  height: number | null,
): ResolutionClass | null {
  if (width === null && height === null) return null;
  const w = width ?? 0;
  const h = height ?? 0;
  if (w >= 3200 || h >= 1800) return '2160p';
  if (w >= 2240 || h >= 1260) return '1440p';
  if (w >= 1600 || h >= 900) return '1080p';
  if (w >= 1120 || h >= 630) return '720p';
  return 'sd';
}

/**
 * Each present listed file of the library (it has a job) with its size now and the summary of
 * its probe now (migration 25): the latest job's output when that output is what is there (as the
 * file page shows it), else the probe the file was last read with.
 */
const FILES_SQL = `WITH cur AS (
  SELECT f.id, f.size_bytes, f.probe_summary, r.before_bytes, r.after_bytes, r.output_summary,
    COALESCE(${replacedSql('f.latest_job_id')}, 0) AS rep
  FROM files f
  LEFT JOIN job_results r ON r.job_id = f.latest_job_id
  WHERE f.library_id = @libraryId AND f.gone_at IS NULL AND f.latest_job_id IS NOT NULL
)
SELECT rep,
  CASE WHEN rep THEN after_bytes ELSE size_bytes END AS size,
  CASE WHEN rep THEN MAX(0, before_bytes - after_bytes) ELSE 0 END AS saved,
  CASE WHEN rep THEN output_summary ELSE probe_summary END AS summary
FROM cur`;

interface FileRow {
  rep: number;
  size: number;
  saved: number;
  summary: string | null;
}

/** A stored probe summary, as migration 25 writes it (the estimate reads it too). */
export interface Summary {
  video: { codec: string; width: number | null; height: number | null; hdr: string | null } | null;
  audioCodecs: string[];
  audioLanguages: (string | null)[];
  subtitleLanguages: (string | null)[];
}

const isList = (v: unknown): v is (string | null)[] => Array.isArray(v);

export function parseSummary(text: string | null): Summary | null {
  if (text === null) return null;
  try {
    const s = JSON.parse(text) as Partial<Summary> | null;
    if (!s || !isList(s.audioCodecs) || !isList(s.audioLanguages)) return null;
    if (!isList(s.subtitleLanguages)) return null;
    return {
      video: s.video ?? null,
      audioCodecs: s.audioCodecs,
      audioLanguages: s.audioLanguages,
      subtitleLanguages: s.subtitleLanguages,
    };
  } catch {
    return null;
  }
}

/** Files and bytes per key of one breakdown. */
class Tally {
  private readonly counts = new Map<string | null, StatCount>();
  add(key: string | null, size: number): void {
    const c = this.counts.get(key);
    if (c) bump(c, size);
    else this.counts.set(key, { files: 1, bytes: size });
  }
  /** Most files first, then most bytes, then by key (null last), so ties keep one order. */
  buckets(): StatBucket[] {
    return [...this.counts]
      .map(([key, c]) => ({ key, ...c }))
      .sort(
        (a, b) =>
          b.files - a.files ||
          b.bytes - a.bytes ||
          (a.key === null ? 1 : b.key === null ? -1 : a.key.localeCompare(b.key)),
      );
  }
}

const zero = (): StatCount => ({ files: 0, bytes: 0 });
function bump(c: StatCount, size: number): void {
  c.files += 1;
  c.bytes += size;
}

/** Resolutions read largest first, the unknown class last. */
const resolutionRank = (key: string | null) => {
  const i = (RESOLUTION_CLASSES as readonly string[]).indexOf(key ?? '');
  return i === -1 ? RESOLUTION_CLASSES.length : i;
};

/**
 * A library's breakdown by what its files hold, from the probes already stored (nothing is read
 * from disk): the main video stream's codec, resolution class and HDR type, and the audio codecs
 * and the audio and subtitle languages, each with file counts and total size now.
 *
 * SQL picks each file's probe now and its size now, one indexed pass over the library's files;
 * the counting happens here over the small stored summaries (about 200 bytes a file). The same
 * counting in SQL (`json_each` and `GROUP BY` over the summaries) measured four to five times
 * slower, since SQLite parses the JSON again on every call.
 */
export function libraryStats(db: Database, libraryId: string): LibraryStatsOutput {
  const rows = db.prepare(FILES_SQL).all({ libraryId }) as FileRow[];
  const total = zero();
  const unread = zero();
  const replaced = { files: 0, savedBytes: 0 };
  const codecs = new Tally();
  const resolutions = new Tally();
  const hdr = new Tally();
  const audioCodecs = new Tally();
  const audioLanguages = new Tally();
  const subtitleLanguages = new Tally();
  const noVideo = zero();
  const noAudio = zero();
  const noSubtitles = zero();
  for (const row of rows) {
    const size = row.size;
    bump(total, size);
    if (row.rep) {
      replaced.files += 1;
      replaced.savedBytes += row.saved;
    }
    const s = parseSummary(row.summary);
    if (!s) {
      bump(unread, size);
      continue;
    }
    if (s.video) {
      codecs.add(s.video.codec, size);
      resolutions.add(resolutionClass(s.video.width, s.video.height), size);
      hdr.add(s.video.hdr, size);
    } else bump(noVideo, size);
    for (const c of s.audioCodecs) audioCodecs.add(c, size);
    for (const l of s.audioLanguages) audioLanguages.add(l, size);
    for (const l of s.subtitleLanguages) subtitleLanguages.add(l, size);
    if (s.audioCodecs.length === 0) bump(noAudio, size);
    if (s.subtitleLanguages.length === 0) bump(noSubtitles, size);
  }
  return {
    total,
    unread,
    replaced,
    video: {
      codecs: codecs.buckets(),
      resolutions: resolutions
        .buckets()
        .sort((a, b) => resolutionRank(a.key) - resolutionRank(b.key)),
      hdr: hdr.buckets(),
      none: noVideo,
    },
    audio: { codecs: audioCodecs.buckets(), languages: audioLanguages.buckets(), none: noAudio },
    subtitles: { languages: subtitleLanguages.buckets(), none: noSubtitles },
  };
}
