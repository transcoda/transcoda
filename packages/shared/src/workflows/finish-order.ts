import { type FinishPhase, finishPhaseRank } from '../plugins/types.ts';
import { RENDER_TYPE } from './render.ts';

// The finish-order rules for one step after another, as the workflow validator walks a path
// (apps/server/src/workflows/validate/paths.ts: FINISH_ORDER, RENDER_TWICE, ELSE_ONLY_NOTIFY).
// The editor's "+" search offers from these, and a server test checks them against the validator
// for every core finish step and plugin phase, so the two cannot drift apart.

/** What the rules read of a node: a node definition or a catalogue entry (null: no phase). */
export interface FinishStepFacts {
  type: string;
  kind: string;
  finishPhase?: FinishPhase | null | undefined;
}

/** The size gate, the quality gate and Approval: `else` (No, Rejected) keeps the original. */
const GATE_TYPES: ReadonlySet<string> = new Set([
  'core:size-gate',
  'core:quality-gate',
  'core:approval',
]);
const GATE_ELSE_PORT = 'else';
/** Approval's Waiting: runs while the result waits, so only notify steps follow it. */
const APPROVAL_TYPE = 'core:approval';
const APPROVAL_WAITING_PORT = 'waiting';
/** The core write nodes; both also declare the 'write' phase. */
const WRITE_TYPES: ReadonlySet<string> = new Set(['core:replace-original', 'core:move-copy']);
const WRITING_PHASES: readonly FinishPhase[] = ['render', 'gate', 'write'];

/** What a path carries to the next step once it has passed a finish step. */
export interface FinishPath {
  /** The rank of the highest finish phase passed (`finishPhaseRank`); -1 for none. */
  rank: number;
  /** Below a gate's `else` (or a Damaged output): no step that renders, gates or writes. */
  noWrite: boolean;
  /** Below Approval's Waiting: only steps that declare the notify phase. */
  notifyOnly?: boolean;
}

/**
 * The path leaving output `port` of a running finish step: its own phase is now the highest
 * passed (a later one would already be an error), and a gate's `else` allows no writing step. A
 * gate's Yes is no different from any other finish output: same-phase steps (another gate,
 * Approval) may follow, as the validator allows. Approval's Waiting leads to notify steps only.
 */
export function finishPathAfter(from: FinishStepFacts, port: string): FinishPath {
  if (from.type === APPROVAL_TYPE && port === APPROVAL_WAITING_PORT) {
    return { rank: finishPhaseRank('notify'), noWrite: true, notifyOnly: true };
  }
  return {
    rank: from.finishPhase ? finishPhaseRank(from.finishPhase) : -1,
    noWrite: GATE_TYPES.has(from.type) && port === GATE_ELSE_PORT,
  };
}

/** A finish step that renders, gates or writes: none may run where no result is written. */
export function rendersGatesOrWrites(step: FinishStepFacts): boolean {
  return (
    step.kind === 'finish' &&
    (step.type === RENDER_TYPE ||
      GATE_TYPES.has(step.type) ||
      WRITE_TYPES.has(step.type) ||
      (!!step.finishPhase && WRITING_PHASES.includes(step.finishPhase)))
  );
}

/**
 * Whether `next` may follow on `path`: only finish steps follow a finish step, never a second
 * Render, nothing that renders, gates or writes below `else`, and no phase earlier than one
 * passed (below Approval's Waiting: the notify phase only). A step with no declared phase fits any
 * phase order.
 */
export function finishStepFits(next: FinishStepFacts, path: FinishPath): boolean {
  if (next.kind !== 'finish' || next.type === RENDER_TYPE) return false;
  if (path.notifyOnly === true) return next.finishPhase === 'notify';
  if (path.noWrite && rendersGatesOrWrites(next)) return false;
  return !next.finishPhase || finishPhaseRank(next.finishPhase) >= path.rank;
}
