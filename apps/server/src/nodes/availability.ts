import type { Capabilities } from '@transcoda/contract';
import { SCRIPT_TYPE } from '@transcoda/shared';
import type { RegisteredNode } from './registry.ts';

export type Availability = { available: true } | { available: false; reason: string };

/** Server settings that decide availability besides ffmpeg. */
export interface AvailabilityEnv {
  outputRoots: string[];
  /** TRANSCODA_SCRIPTS: false turns Script nodes off (absent: on). */
  scripts?: boolean | undefined;
}

/** Why a Script node cannot run when TRANSCODA_SCRIPTS=false (docs/script-node.md). */
export const SCRIPTS_OFF_TEXT =
  'Script nodes are turned off on this server (TRANSCODA_SCRIPTS=false)';

export const MOVE_COPY_TYPE = 'core:move-copy';
/** The size gate: `pass` continues, `else` keeps the original and runs the non-writing steps. */
export const SIZE_GATE_TYPE = 'core:size-gate';
export const SIZE_GATE_ELSE_PORT = 'else';
/**
 * The Approval step: `pass` (Approved) continues once a person approves the parked result; `else`
 * (Rejected) keeps the original and runs the non-writing steps, as a size gate's `else` does.
 */
export const APPROVAL_TYPE = 'core:approval';
/**
 * Approval's Waiting: the notify steps there run while the result waits for an answer (and once
 * more as a reminder); nothing else may follow it (docs/dev/engine.md, "Approval").
 */
export const APPROVAL_WAITING_PORT = 'waiting';

/**
 * The Quality gate: `pass` continues when the result's VMAF reaches the minimum; `else` keeps the
 * original and runs the non-writing steps, as a size gate's `else` does. Needs the scoring ffmpeg.
 */
export const QUALITY_GATE_TYPE = 'core:quality-gate';

/** Convert Dolby Vision: needs dovi_tool and mkvmerge (`capabilities.dolbyVision`). */
export const DOLBY_VISION_TYPE = 'core:dolby-vision';

/**
 * The finish steps with a Yes/No branch whose `else` keeps the original (size gate, quality gate,
 * approval).
 */
export function isGateType(type: string): boolean {
  return type === SIZE_GATE_TYPE || type === QUALITY_GATE_TYPE || type === APPROVAL_TYPE;
}
export {
  CHECK_SOURCE_DAMAGED_PORT,
  CHECK_SOURCE_TYPE,
  RENDER_DAMAGED_PORT,
  RENDER_TYPE,
} from '@transcoda/shared';

/** Callers pass the registry entry: a plugin node can be unavailable because its process is down. */
export function nodeAvailability(
  entry: RegisteredNode,
  caps: Capabilities,
  env: AvailabilityEnv,
): Availability {
  const { def } = entry;
  const down = entry.unavailable?.() ?? null;
  if (down !== null) return { available: false, reason: down };
  if (def.type === MOVE_COPY_TYPE && env.outputRoots.length === 0) {
    return { available: false, reason: 'needs an output folder (server setting)' };
  }
  if (def.type === SCRIPT_TYPE && env.scripts === false) {
    return { available: false, reason: SCRIPTS_OFF_TEXT };
  }
  if (def.type === QUALITY_GATE_TYPE && caps.vmaf?.available !== true) {
    // The reason says why, so the person can fix it (docs/env.md, TRANSCODA_VMAF_FFMPEG_PATH).
    const why = caps.vmaf?.available === false ? `: ${caps.vmaf.error}` : '';
    return { available: false, reason: `needs VMAF scoring, which is not available${why}` };
  }
  if (def.type === DOLBY_VISION_TYPE && caps.dolbyVision?.available !== true) {
    // The reason names the missing tool (docs/env.md, TRANSCODA_DOVI_TOOL_PATH).
    const why = caps.dolbyVision?.available === false ? `: ${caps.dolbyVision.error}` : '';
    return { available: false, reason: `needs dovi_tool and mkvmerge${why}` };
  }
  const { encoders = [], filters = [], hwaccels = [] } = def.requires ?? {};
  if (encoders.length + filters.length + hwaccels.length === 0) return { available: true };
  if (!caps.available) return { available: false, reason: 'ffmpeg is not available' };
  const missing = [
    ...encoders.filter((e) => !caps.encoders.includes(e)).map((e) => `encoder ${e}`),
    ...filters.filter((f) => !caps.filters.includes(f)).map((f) => `filter ${f}`),
    ...hwaccels.filter((h) => !caps.hwaccels.includes(h)).map((h) => `hwaccel ${h}`),
  ];
  return missing.length === 0
    ? { available: true }
    : { available: false, reason: `missing ${missing.join(', ')}` };
}
