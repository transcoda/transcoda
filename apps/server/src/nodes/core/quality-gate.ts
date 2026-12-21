import { defineNode } from '@transcoda/sdk';
import type { JsonValue } from '@transcoda/shared';
import { z } from 'zod';
import { QUALITY_GATE_TYPE } from '../availability.ts';
import { filePort, passElse } from './common.ts';

/** The VMAF a result needs by default: about where most people stop seeing a difference. */
const DEFAULT_MIN_VMAF = 93;

/**
 * The round-trip VMAF an upscaled result needs by default (#468). An upscale is scored scaled
 * back to the source's size with the NEG model, which reads lower than a direct score: a lanczos
 * upscale alone scores about 97, encoded at CRF 24 about 95, and blurred (detail lost, a quarter
 * size and back) or encoded at CRF 32 about 84 to 88. 90 lets a normal encode through and keeps
 * the original for those.
 */
const DEFAULT_MIN_UPSCALE_VMAF = 90;

const QualityGateSettingsSchema = z.object({
  minVmaf: z.number().min(0).max(100).default(DEFAULT_MIN_VMAF).describe('VMAF at least').meta({
    help: 'VMAF scores the result against the source from 0 to 100. Around 93 to 95 most people see no difference; 100 is identical.',
  }),
  minVmafUpscaled: z
    .number()
    .min(0)
    .max(100)
    .default(DEFAULT_MIN_UPSCALE_VMAF)
    .describe('VMAF at least, for an upscale')
    .meta({
      help: 'An upscaled result is scaled back to the source size and scored against it with VMAF NEG, which does not reward sharpening. It reads lower than a direct score: about 95 for a good encode, about 85 for a blurred one.',
    }),
  measure: z
    .enum(['sampled', 'full'])
    .default('sampled')
    .describe(
      'Measure; Sampled scores six 4-second parts spread over the file, Every frame scores the whole file (slower, about as long as a fast encode)',
    ),
});

/** How the gate measures: the segments it samples, or the whole file. */
export const QUALITY_GATE_SAMPLES = { count: 6, seconds: 4 } as const;

/**
 * The Quality gate's action. Core-only like Approval's, so it is not part of the SDK's
 * `FinishAction` (the 1.x API stays as it is): the walk adds it for a Quality gate node, and only
 * the engine reads it.
 */
export interface QualityGateAction {
  kind: 'quality-gate';
  minVmaf: number;
  /** The minimum for a result larger than its source, scored by round trip. */
  minVmafUpscaled: number;
  measure: 'sampled' | 'full';
  nodeId: string;
  workflowPath: string[];
}

/**
 * A finish step that scores the rendered result against its source with VMAF, at the result's
 * picture size (docs/dev/engine.md, "Quality gate"). Yes: the score reaches the minimum and the
 * finish steps continue. No: the original is kept and only the non-writing steps wired to No run,
 * as at a Size gate. Needs the scoring ffmpeg (capabilities.vmaf); without it the node is
 * unavailable.
 */
export const qualityGate = defineNode({
  type: QUALITY_GATE_TYPE,
  version: 1,
  kind: 'finish',
  finishPhase: 'gate',
  title: 'Quality gate',
  description:
    'Does the result still look like the source? Scores it with VMAF. Yes: the finish steps continue. No: the original is kept and only the steps wired to No run.',
  icon: 'eye',
  inputs: [filePort],
  outputs: passElse,
  onNodeSettings: ['minVmaf'],
  settings: QualityGateSettingsSchema,
  async finish(_ctx, { minVmaf, measure }) {
    return {
      actions: [],
      reason: `quality gate: VMAF at least ${minVmaf} (${measure === 'full' ? 'every frame' : 'sampled'})`,
    };
  },
});

/** The Quality gate node's action, from its stored settings (the defaults when unreadable). */
export function qualityGateActionOf(
  nodeId: string,
  workflowPath: string[],
  settings: Record<string, JsonValue>,
): QualityGateAction {
  const parsed = QualityGateSettingsSchema.safeParse(settings);
  return {
    kind: 'quality-gate',
    minVmaf: parsed.success ? parsed.data.minVmaf : DEFAULT_MIN_VMAF,
    minVmafUpscaled: parsed.success ? parsed.data.minVmafUpscaled : DEFAULT_MIN_UPSCALE_VMAF,
    measure: parsed.success ? parsed.data.measure : 'sampled',
    nodeId,
    workflowPath: [...workflowPath],
  };
}
