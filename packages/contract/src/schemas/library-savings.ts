import { z } from 'zod';
import { LibraryIdInputSchema } from './libraries.ts';
import { StatCountSchema } from './library-files.ts';

/** About how many bytes: the low and high end of a range and the middle of it. */
export const SavingRangeSchema = z.object({
  low: z.number().int(),
  middle: z.number().int(),
  high: z.number().int(),
});
export type SavingRange = z.infer<typeof SavingRangeSchema>;

/**
 * One class of the files a workflow would encode: the source's video codec and resolution class
 * (a `RESOLUTION_CLASSES` key, null when the size is unknown), and the video encoder and its
 * settings. `results` measured results of the same class back its range; `ratio` (output size
 * over source size: the 25th, 50th and 75th percentile) and `saving` are null below `minResults`.
 */
export const SavingsClassSchema = z.object({
  sourceCodec: z.string(),
  resolution: z.string().nullable(),
  encoder: z.string(),
  /** `crf 24`, `preset medium`, `pix_fmt yuv420p10le`, `scale 1920x1080`, `deinterlace`. */
  settings: z.array(z.string()),
  results: z.number().int().min(0),
  ratio: z.object({ low: z.number(), middle: z.number(), high: z.number() }).nullable(),
  files: z.number().int().min(0),
  bytes: z.number().int().min(0),
  saving: SavingRangeSchema.nullable(),
});
export type SavingsClass = z.infer<typeof SavingsClassSchema>;

/** What an estimate found. Every listed file of the library is in exactly one count. */
export const SavingsResultSchema = z.object({
  files: StatCountSchema,
  /** No stored probe of what is there now. */
  unread: StatCountSchema,
  /** A real run of the workflow already ended on the file (done, nothing to do, kept). */
  alreadyProcessed: StatCountSchema,
  /** Nothing to do, or the path keeps the file or writes the result elsewhere. */
  noReplace: StatCountSchema,
  /** It would replace the file without encoding video (a remux, track changes): not estimated. */
  tracksOnly: StatCountSchema,
  /** The walk could not decide: a plugin step, or a step that failed. */
  unknown: StatCountSchema,
  /** The most common reasons among `unknown`, most files first (at most five). */
  unknownReasons: z.array(z.object({ reason: z.string(), files: z.number().int().min(0) })),
  /** It would encode the video and replace the file. */
  encode: StatCountSchema,
  /** The part of `encode` in a class with enough measured results. */
  estimated: StatCountSchema,
  /** The space the `estimated` files would likely save; null when none is estimated. */
  saving: SavingRangeSchema.nullable(),
  /** Largest first. */
  classes: z.array(SavingsClassSchema),
  /** Measured results read (the newest, from every workflow and library). */
  measured: z.number().int().min(0),
  minResults: z.number().int().min(1),
});
export type SavingsResult = z.infer<typeof SavingsResultSchema>;

export const SAVINGS_STATES = ['running', 'done', 'canceled', 'failed'] as const;

/** An estimate of one library, running or finished; kept in memory until the server restarts. */
export const SavingsEstimateSchema = z.object({
  workflow: z.object({ id: z.string(), name: z.string(), version: z.number().int() }),
  state: z.enum(SAVINGS_STATES),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** Files walked so far of the files listed when it started. */
  progress: z.object({ done: z.number().int().min(0), total: z.number().int().min(0) }),
  error: z.string().nullable(),
  /** Set once the estimate is done. */
  result: SavingsResultSchema.nullable(),
});
export type SavingsEstimate = z.infer<typeof SavingsEstimateSchema>;

/**
 * `libraries.savings`: the library's estimate (null before the first since the server started)
 * and the workflows one can be made for, the library's feeder first (`feeds`).
 */
export const LibrarySavingsOutputSchema = z.object({
  estimate: SavingsEstimateSchema.nullable(),
  workflows: z.array(
    z.object({ id: z.string(), name: z.string(), version: z.number().int(), feeds: z.boolean() }),
  ),
});
export type LibrarySavingsOutput = z.infer<typeof LibrarySavingsOutputSchema>;

export const LibrarySavingsStartInputSchema = LibraryIdInputSchema.extend({
  workflowId: z.string().min(1),
});
