import { type AnyFinishAction, defineNode } from '@transcoda/sdk';
import type { BranchGuard, JsonValue } from '@transcoda/shared';
import { z } from 'zod';
import { APPROVAL_TYPE, APPROVAL_WAITING_PORT, QUALITY_GATE_TYPE } from '../availability.ts';
import { filePort } from './common.ts';
import { type QualityGateAction, qualityGateActionOf } from './quality-gate.ts';

/** The longest an Approval step waits for an answer. */
export const APPROVAL_EXPIRE_DAYS_MAX = 30;
const DEFAULT_EXPIRE_DAYS = 7;

const ApprovalSettingsSchema = z.object({
  expireAfterDays: z
    .number()
    .int()
    .min(1)
    .max(APPROVAL_EXPIRE_DAYS_MAX)
    .default(DEFAULT_EXPIRE_DAYS)
    .describe('Wait at most (days)')
    .meta({
      help: 'With no answer by then the result is rejected: it is discarded and the original kept.',
    }),
});

/**
 * The Approval step's action. Core-only, so it is not part of the SDK's `FinishAction` (the 1.x
 * API stays as it is): the walk adds it for an Approval node, and only the engine reads it.
 */
export interface ApprovalAction {
  kind: 'approval';
  expireAfterDays: number;
  nodeId: string;
  workflowPath: string[];
}

/**
 * What the walk adds to an action behind or of a plugin finish step with outputs (SDK 1.6.0;
 * docs/dev/engine.md, "Plugin finish steps with outputs"): `when` the action runs (absent:
 * always), and on the branching step's own action the outputs it may pick, first one first.
 */
export interface BranchTags {
  when?: BranchGuard | undefined;
  branchOutputs?: string[] | undefined;
}

/** What the walk collects and the pipeline runs: the SDK's actions plus the core-only ones. */
export type EngineFinishAction = (AnyFinishAction | ApprovalAction | QualityGateAction) &
  BranchTags;

/**
 * A finish step that parks the rendered and verified result until a person approves or rejects
 * it on the job page (docs/dev/engine.md, "Approval"). Approved continues the finish steps;
 * Rejected, or no answer in time, discards the result and keeps the original, and runs only the
 * non-writing steps wired to it. Nothing is written while it waits. The notify steps wired to
 * Waiting run once the result is parked, and once more a day before it expires (a reminder).
 */
export const approval = defineNode({
  type: APPROVAL_TYPE,
  version: 1,
  kind: 'finish',
  finishPhase: 'gate',
  title: 'Approval',
  description:
    'Holds the result until a person approves it on the job page. Approved: the finish steps continue. Rejected, or no answer in time: the original is kept. Waiting: notifications that a result waits, and a reminder a day before it expires.',
  icon: 'user-check',
  inputs: [filePort],
  // `pass` and `else` are the size gate's ids, so the walk and validation treat both gates alike.
  // Waiting (only notify steps) runs while the result waits; the file goes on by the other two.
  outputs: [
    { id: 'pass', label: 'Approved', type: 'file' },
    { id: 'else', label: 'Rejected', type: 'file' },
    { id: APPROVAL_WAITING_PORT, label: 'Waiting', type: 'file' },
  ],
  settings: ApprovalSettingsSchema,
  async finish(_ctx, { expireAfterDays }) {
    return {
      actions: [],
      reason: `wait for a person to approve the result (up to ${expireAfterDays} days)`,
    };
  },
});

/** The Approval node's action, from its stored settings (the default wait when unreadable). */
export function approvalActionOf(
  nodeId: string,
  workflowPath: string[],
  settings: Record<string, JsonValue>,
): ApprovalAction {
  const parsed = ApprovalSettingsSchema.safeParse(settings);
  return {
    kind: 'approval',
    expireAfterDays: parsed.success ? parsed.data.expireAfterDays : DEFAULT_EXPIRE_DAYS,
    nodeId,
    workflowPath: [...workflowPath],
  };
}

/**
 * The core-only actions the walk adds for a node of `type` (an Approval's, a Quality gate's): they
 * are not SDK actions, so the node's finish hook cannot return them. None for any other node.
 */
export function coreOnlyActions(
  type: string,
  nodeId: string,
  workflowPath: string[],
  settings: Record<string, JsonValue>,
): (ApprovalAction | QualityGateAction)[] {
  if (type === APPROVAL_TYPE) return [approvalActionOf(nodeId, workflowPath, settings)];
  if (type === QUALITY_GATE_TYPE) return [qualityGateActionOf(nodeId, workflowPath, settings)];
  return [];
}
