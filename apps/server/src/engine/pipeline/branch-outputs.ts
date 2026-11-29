// Plugin finish steps with outputs (SDK 1.6.0) while the finish steps run: which output each one
// took, whether a later step runs, and the job's walk without the steps it did not take
// (docs/dev/engine.md, "Plugin finish steps with outputs").
import type { FinishRunResult } from '@transcoda/sdk';
import { type BranchChoices, branchKey, guardHolds, guardPossible } from '@transcoda/shared';
import { findJob, type JobRow } from '../../db/repos/jobs/jobs.ts';
import type { EngineFinishAction } from '../../nodes/core/approval.ts';
import type { JobControl } from '../queue/scheduler.ts';
import { actionNode, type PathStep } from '../walk/walk.ts';
import type { PipelineCore } from './core.ts';
import { stepOf } from './types.ts';

/**
 * The output a step's answer takes: the one it names, else on success its first output, else
 * none. `unknown` is a name the step does not have (it takes none then). A step without outputs
 * to pick from (`outputs` undefined) takes none and is never a branch.
 */
export function outputTaken(
  outputs: readonly string[] | undefined,
  result: FinishRunResult,
): { port: string | null; unknown: string | null } {
  if (outputs === undefined) return { port: null, unknown: null };
  if (result.output === undefined)
    return { port: result.ok ? (outputs[0] ?? null) : null, unknown: null };
  return outputs.includes(result.output)
    ? { port: result.output, unknown: null }
    : { port: null, unknown: result.output };
}

/**
 * The walk once the branching steps in `taken` picked: each one's step leaves by the output it
 * took, and a step that can no longer run (every way to it needs another output) leaves the walk.
 */
export function prunedWalk(walk: readonly PathStep[], taken: BranchChoices): PathStep[] {
  return walk.flatMap((s) => {
    if (!guardPossible(s.when, taken)) return [];
    const key = branchKey(s);
    return taken.has(key) && s.port === null ? [{ ...s, port: taken.get(key) ?? null }] : [s];
  });
}

/** The outputs the branching steps of one run of finish steps took, in the order they ran. */
export class BranchRun {
  private readonly taken = new Map<string, string | null>();

  /** Whether `action` runs: every output it needs was taken (always, for an untagged one). */
  runs(action: EngineFinishAction): boolean {
    return guardHolds(action.when, this.taken);
  }

  /**
   * A branching step answered (`port`), or was skipped (null): records it and takes the steps it
   * did not lead to off the job's walk (`owner`'s, else the job row's). Nothing for any other
   * step.
   */
  took(
    core: PipelineCore,
    job: JobRow,
    ctl: JobControl,
    owner: { walkPath: PathStep[] } | null,
    action: EngineFinishAction,
    port: string | null,
  ): void {
    const at = actionNode(action);
    if (action.branchOutputs === undefined || at === null) return;
    this.taken.set(branchKey(at), port);
    const walk = owner?.walkPath ?? (findJob(core.deps.db, job.id)?.walkPath ?? []).map(stepOf);
    const pruned = prunedWalk(walk, this.taken);
    if (owner) owner.walkPath = pruned;
    core.update(job, ctl, { walkPath: pruned });
  }
}
