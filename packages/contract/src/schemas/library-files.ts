import { z } from 'zod';
import { JOBS_LIST_MAX, JobMediaSchema, JobProbeSchema, JobSchema } from './jobs.ts';
import { SeasonParamSchema } from './libraries.ts';

/** The most shows and movies one titles page returns. */
export const LIBRARY_TITLES_MAX = 120;
/** The most files one files page returns (the server's own cap, repeated like JOBS_LIST_MAX). */
export const LIBRARY_FILES_MAX = 200;

/**
 * The job whose poster a card shows: `id` is that job's id, so `GET /jobs/{id}/poster` serves it.
 * `of: 'show'` (show cards only): the show's own poster, served by `GET /jobs/{id}/poster?of=show`.
 */
export const PosterRefSchema = z.object({
  id: z.string(),
  media: JobMediaSchema,
  of: z.literal('show').optional(),
});
export type PosterRef = z.infer<typeof PosterRefSchema>;

/** A restored replace counts as `other`. */
export const OutcomeCountsSchema = z.object({
  replaced: z.number().int(),
  kept: z.number().int(),
  failed: z.number().int(),
  other: z.number().int(),
});
export type OutcomeCounts = z.infer<typeof OutcomeCountsSchema>;

export const FileSortSchema = z.enum(['title', 'size', 'lastRun', 'result']);
export type FileSort = z.infer<typeof FileSortSchema>;

export const LibraryTitlesInputSchema = z.object({
  id: z.string(),
  search: z.string().max(200).optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(LIBRARY_TITLES_MAX).default(60),
});
export const LibraryTitleSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('show'),
    key: z.string(),
    title: z.string(),
    year: z.number().int().nullable(),
    poster: PosterRefSchema.nullable(),
    episodes: z.number().int(),
    seasons: z.number().int(),
    outcomes: OutcomeCountsSchema,
    savedBytes: z.number().int(),
  }),
  z.object({
    type: z.literal('movie'),
    fileId: z.string(),
    poster: PosterRefSchema.nullable(),
    latest: JobSchema,
  }),
]);
export const LibraryTitlesOutputSchema = z.object({
  items: z.array(LibraryTitleSchema),
  total: z.number().int(),
});
export type LibraryTitle = z.infer<typeof LibraryTitleSchema>;
export type LibraryTitlesOutput = z.infer<typeof LibraryTitlesOutputSchema>;

export const LibrarySeasonsInputSchema = z.object({ id: z.string(), show: z.string() });
export const LibrarySeasonsOutputSchema = z.object({
  title: z.string(),
  year: z.number().int().nullable(),
  seasons: z.array(
    z.object({
      season: z.union([z.number().int(), z.literal('none')]),
      episodes: z.number().int(),
      poster: PosterRefSchema.nullable(),
      outcomes: OutcomeCountsSchema,
      savedBytes: z.number().int(),
    }),
  ),
});
export type LibrarySeasonsOutput = z.infer<typeof LibrarySeasonsOutputSchema>;

export const LibraryFilesInputSchema = z
  .object({
    id: z.string(),
    show: z.string().optional(),
    season: SeasonParamSchema.optional(),
    search: z.string().max(200).optional(),
    /** Only the files whose latest job found the source damaged (the library's health page). */
    damaged: z.boolean().optional(),
    sort: FileSortSchema.default('title'),
    desc: z.boolean().default(false),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(LIBRARY_FILES_MAX).default(100),
  })
  // A season alone would also match movies (no season), so it only means something within a show.
  .refine((v) => v.season === undefined || v.show !== undefined, {
    message: 'season needs show',
    path: ['season'],
  });
export type LibraryFilesInput = z.infer<typeof LibraryFilesInputSchema>;

export const LibraryFileSchema = z.object({
  id: z.string(),
  path: z.string(),
  fileName: z.string(),
  /** What is there now. */
  sizeBytes: z.number().int(),
  /** The original's size when the latest job replaced the file (restore not in effect). */
  originalBytes: z.number().int().nullable(),
  mtime: z.iso.datetime(),
  gone: z.boolean(),
  poster: PosterRefSchema.nullable(),
  latest: JobSchema,
});
export const LibraryFilesOutputSchema = z.object({
  files: z.array(LibraryFileSchema),
  total: z.number().int(),
});
export type LibraryFile = z.infer<typeof LibraryFileSchema>;
export type LibraryFilesOutput = z.infer<typeof LibraryFilesOutputSchema>;

export const LibraryFileInputSchema = z.object({
  id: z.string(),
  fileId: z.string(),
  jobsOffset: z.number().int().min(0).default(0),
  jobsLimit: z.number().int().min(1).max(JOBS_LIST_MAX).default(50),
});
export const LibraryFileDetailSchema = z.object({
  file: LibraryFileSchema,
  /**
   * The show page this file's episode belongs to, as the titles list keys it; null unless the
   * file's stored media says episode (a movie, or no job has media).
   */
  showKey: z.string().nullable(),
  /** The file's season in the season routes' form; null exactly when `showKey` is. */
  season: z.union([z.number().int(), z.literal('none')]).nullable(),
  /** The file as it is now. */
  now: JobProbeSchema.nullable(),
  /** The original, when the latest job replaced the file (restore not in effect). */
  before: JobProbeSchema.nullable(),
  /** Newest first. */
  jobs: z.array(JobSchema),
  jobsTotal: z.number().int(),
});
export type LibraryFileDetail = z.infer<typeof LibraryFileDetailSchema>;

/** Files and their total size now. */
export const StatCountSchema = z.object({
  files: z.number().int().min(0),
  bytes: z.number().int().min(0),
});
export type StatCount = z.infer<typeof StatCountSchema>;

/** One value of a breakdown; `key` null: an untagged language, or a video with no size. */
export const StatBucketSchema = StatCountSchema.extend({ key: z.string().nullable() });
export type StatBucket = z.infer<typeof StatBucketSchema>;

/** The resolution classes, largest first. A file is in the largest its width or height reaches. */
export const RESOLUTION_CLASSES = ['2160p', '1440p', '1080p', '720p', 'sd'] as const;

/**
 * `libraries.stats`: what a library's files hold, from the probes already stored (the probe a
 * file was last read with, or the output of the job that replaced it). Every list is most files
 * first, except resolutions, largest first. Present files the library lists, at their size now.
 */
export const LibraryStatsOutputSchema = z.object({
  total: StatCountSchema,
  /** Files with no stored probe yet, or one from before output probes were kept. */
  unread: StatCountSchema,
  /** Files whose latest job's output is what is there now, and the bytes that saved. */
  replaced: z.object({ files: z.number().int().min(0), savedBytes: z.number().int().min(0) }),
  video: z.object({
    /** By the main video stream (cover art and stills never count): ffmpeg's codec name. */
    codecs: z.array(StatBucketSchema),
    /** A `RESOLUTION_CLASSES` key. */
    resolutions: z.array(StatBucketSchema),
    /** `none` (SDR), `hdr10`, `hlg`, `dolby-vision`. */
    hdr: z.array(StatBucketSchema),
    /** Read files without a video stream. */
    none: StatCountSchema,
  }),
  /** A file counts once under each codec and language it has a track in (ISO 639-2 codes). */
  audio: z.object({
    codecs: z.array(StatBucketSchema),
    languages: z.array(StatBucketSchema),
    none: StatCountSchema,
  }),
  subtitles: z.object({ languages: z.array(StatBucketSchema), none: StatCountSchema }),
});
export type LibraryStatsOutput = z.infer<typeof LibraryStatsOutputSchema>;
