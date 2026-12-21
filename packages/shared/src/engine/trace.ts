import { z } from 'zod';
import { IdSchema, JsonValueSchema } from '../workflows/graph.ts';
import { STREAM_TYPES } from './probe.ts';

/** `pass`: a node on the path without a hook (trigger, Run sub-workflow, sub-workflow Start/End). */
export const TRACE_PHASES = ['pass', 'data', 'decide', 'build', 'finish'] as const;

/** A stream a node changed, as the trace's `changes` names it. */
const ChangedStreamSchema = z.object({
  /** The probe index; negative for a stream from an extra input file (`StreamPlan.sourceIndex`). */
  index: z.number().int(),
  type: z.enum(STREAM_TYPES),
  /** The codec after the node (before it, for a dropped stream). */
  codec: z.string(),
  language: z.string().nullable(),
  forced: z.boolean(),
  /** A stream from an extra input: that file's base name. */
  file: z.string().optional(),
});

/** A stream the node converts (or adds as a conversion): what it is encoded to. */
const ConvertedStreamSchema = ChangedStreamSchema.extend({
  /** The codec before the node (an added copy: its source's). */
  from: z.string(),
  encoder: z.string().nullable(),
  quality: z.number().nullable(),
  preset: z.string().nullable(),
  bitrateKbps: z.number().nullable(),
  channels: z.number().int().nullable(),
  pixelFormat: z.string().nullable(),
  /** Normalized to this integrated loudness (LUFS) in two passes; absent when not normalized. */
  loudnessLufs: z.number().optional(),
  /**
   * Encode video's VMAF mode: the score the quality is searched for while encoding (`quality` is
   * then null in the build's trace). Absent for a fixed quality or bitrate.
   */
  targetVmaf: z.number().optional(),
  /**
   * A video encode's picture changes (`StreamPlan.videoFilters`): deinterlaced, the part of the
   * picture kept, the denoise, the output size and how an upscale enlarged it. Absent when the
   * picture is encoded as the source has it, and in traces written before it existed.
   */
  videoFilters: z
    .object({
      deinterlace: z.literal(true).optional(),
      crop: z
        .object({ width: z.number(), height: z.number(), x: z.number(), y: z.number() })
        .optional(),
      denoise: z.string().optional(),
      scale: z.object({ width: z.number(), height: z.number() }).optional(),
      upscaler: z.string().optional(),
    })
    .optional(),
});

/**
 * What an action node's build hook changed in the build model (the output file), so screens can
 * say it in words without reading the reason. Every list is empty and both flags false when the
 * node changed nothing.
 */
export const TraceChangesSchema = z.object({
  /** The container, when the node changed it. */
  container: z.object({ from: z.string(), to: z.string() }).optional(),
  /** Kept before the node, not after it. */
  dropped: z.array(ChangedStreamSchema),
  /** Kept after the node, not before it: a new stream (an added copy, an embedded file) or one kept again. */
  added: z.array(ConvertedStreamSchema),
  /** Kept on both sides, encoded differently after the node (or copied again). */
  converted: z.array(ConvertedStreamSchema),
  /** Kept after the node with its default flag changed. */
  defaults: z.array(ChangedStreamSchema.extend({ before: z.boolean(), after: z.boolean() })),
  /** The kept streams are in another order. */
  reordered: z.boolean(),
  /** Anything else the output differs in: titles, forced and other flags, ffmpeg options. */
  other: z.boolean(),
});
export type TraceChanges = z.infer<typeof TraceChangesSchema>;

/** Whether `changes` says the node changed the output at all. */
export function changesFile(changes: TraceChanges): boolean {
  return (
    changes.container !== undefined ||
    changes.dropped.length > 0 ||
    changes.added.length > 0 ||
    changes.converted.length > 0 ||
    changes.defaults.length > 0 ||
    changes.reordered ||
    changes.other
  );
}

/** The most tracks a trace entry's input lists; the rest are counted in `tracksCut`. */
export const MAX_TRACE_INPUT_TRACKS = 32;

/** What the trace records in place of a setting or data value that may be a secret. */
export const TRACE_HIDDEN = '(hidden)';

/** A track of the file as it reached a node. */
const TraceTrackSchema = z.object({
  /** The probe index; negative for a stream from an extra input file. */
  index: z.number().int(),
  type: z.enum(STREAM_TYPES),
  codec: z.string(),
  language: z.string().nullable(),
  default: z.boolean(),
  forced: z.boolean(),
  /** A stream from an extra input: that file's base name. */
  file: z.string().optional(),
});
export type TraceTrack = z.infer<typeof TraceTrackSchema>;

/**
 * What a node got, recorded with its entry. Each part is absent when it does not apply or was not
 * known (and every part in traces written before it existed). Values are kept small: long strings
 * and lists are clipped with "…", URLs keep only their scheme and host, values of keys that may
 * hold a secret read `(hidden)`, and the `…Cut` counts say how much was left out.
 */
export const TraceInputSchema = z.object({
  /**
   * The file's tracks as they reached the node, in output order: the source's for a condition
   * (decided before anything is built), the build model so far for an action or finish step.
   */
  tracks: z.array(TraceTrackSchema).max(MAX_TRACE_INPUT_TRACKS).optional(),
  /** How many more tracks the file had than `tracks` lists. */
  tracksCut: z.number().int().min(1).optional(),
  /** The settings the hook ran with: defaults and shared values filled in. */
  settings: z.record(z.string(), JsonValueSchema).optional(),
  /** How many settings were left out to keep the entry small. */
  settingsCut: z.number().int().min(1).optional(),
  /** The values on the node's data inputs, by input port id ('unknown' when not known). */
  data: z.record(z.string(), JsonValueSchema).optional(),
  /** How many data inputs were left out to keep the entry small. */
  dataCut: z.number().int().min(1).optional(),
});
export type TraceInput = z.infer<typeof TraceInputSchema>;

/**
 * One node evaluation in a job's trace. Findings for a data node are
 * `{ [outputPortId]: value }` (e.g. `{ language: 'jpn' }`), so the UI can label data edges.
 * Every node on the file's path has an entry whose `port` is the file output the file took.
 */
export const TraceEntrySchema = z.object({
  /** Monotonic within a job: the order the entries were made in. */
  seq: z.number().int().min(1),
  attempt: z.number().int().min(1),
  nodeId: IdSchema,
  /** Run-node ids from the top-level graph down to the graph that holds nodeId; [] at top level. */
  workflowPath: z.array(IdSchema),
  phase: z.enum(TRACE_PHASES),
  port: z.string().nullable(),
  reason: z.string(),
  findings: z.record(z.string(), JsonValueSchema),
  /**
   * Who wrote the entry's reason. Absent = core. `plugin`: a plugin node; `script`: a Script
   * node, whose reason and console lines its code wrote (and can quote media tags).
   */
  source: z.enum(['core', 'plugin', 'script']).optional(),
  /**
   * An action node whose build hook ran: what it changed in the build model. Absent on every other
   * entry (and in traces written before it existed).
   */
  changes: TraceChangesSchema.optional(),
  /**
   * What the node got: the tracks, its settings, its data inputs. Absent on entries for nodes
   * that run no hook (trigger, Run sub-workflow, Start and End, bypassed), on the entries the
   * pipeline adds after the walk, and in traces written before it existed.
   */
  input: TraceInputSchema.optional(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
});
export type TraceEntry = z.infer<typeof TraceEntrySchema>;

/**
 * What the job recorded against one node besides its trace: a `problem` (after the write, the job
 * is still done) or a `warning`, worded as in the result's problems and warnings (a webhook that
 * did not send, a plugin finish step that failed). The job page shows it as the node's badge.
 */
export const NodeProblemSchema = z.object({
  workflowPath: z.array(IdSchema),
  nodeId: IdSchema,
  severity: z.enum(['problem', 'warning']),
  message: z.string(),
});
export type NodeProblem = z.infer<typeof NodeProblemSchema>;

/** A trace reason that says the job was canceled while the node ran (`canceled: …`). */
export const TRACE_CANCELED = 'canceled:';

/**
 * A trace reason that says a step on the job's walk never started: the job stopped before it
 * (`not run: …`). The engine writes it for the steps behind an Approval's Waiting that a cancel
 * came before, since it puts them all on the walk before the first one runs.
 */
export const TRACE_NOT_RUN = 'not run:';
