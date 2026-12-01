// The walk's results: the path a file takes, the side branches the pipeline may run (a gate's
// else, Approval's Waiting, Render's Damaged) and what the build collected.
import type { BuildModel, DataValue } from '@transcoda/sdk';
import type { BranchGuard, WorkflowGraph } from '@transcoda/shared';
import type { EngineFinishAction } from '../../nodes/core/approval.ts';
import type { AutoPick } from '../model/model.ts';

/**
 * One node on the file's path and the file output it left by (null: it never left, or a plugin
 * finish step with outputs that has not picked one yet).
 */
export interface PathStep {
  /** Run-node ids from the top-level graph down to the node's graph; [] at top level. */
  workflowPath: string[];
  nodeId: string;
  port: string | null;
  /**
   * A finish step behind a plugin finish step's outputs: the outputs that must be taken for it to
   * run (`BranchGuard`). Absent: it runs whatever such a step picks. The API's walk steps carry
   * it too, for the job page.
   */
  when?: BranchGuard | undefined;
}

export interface NodeRef extends PathStep {
  graph: WorkflowGraph;
}

export type WalkFailure = {
  kind: 'failed';
  nodeId: string;
  workflowPath: string[];
  reason: string;
  /** The path up to and including the failing node. */
  path: PathStep[];
  /**
   * A hook failed in a way a second attempt may fix (the pipeline's retry-once rule): a plugin's
   * retryable error, or a core node's (Check source could not read the file).
   */
  retryable: boolean;
};

/** Where the path left a Check source by Damaged, and what it found. */
export interface SourceDamagedAt {
  nodeId: string;
  damage: { reason: string; stream?: string };
}

/** Data-node values by `dataKey` → `{ [outputPortId]: value }`. */
export type DataMemo = Map<string, Record<string, DataValue>>;

export type DecidedPath = {
  kind: 'decided';
  /** Every node the file passes, in order (trigger, Run nodes, Start/End of sub-workflows included). */
  nodes: NodeRef[];
  /**
   * Per size gate (by node id, top level only), the finish nodes behind its `else`, in order.
   * They are not on `nodes`: the file leaves by `else` only when the gate fails.
   */
  elseNodes: Map<string, NodeRef[]>;
  /**
   * Per Approval (by node id, top level only), the notify steps behind its Waiting, in order.
   * They are not on `nodes`: they run while the result waits, and the file goes on by Approved
   * or Rejected.
   */
  waitingNodes: Map<string, NodeRef[]>;
  /**
   * Per Render with Quality check on (by node id, top level only), the finish nodes behind its
   * Damaged, in order. They are not on `nodes`: the file leaves by Damaged only when the source
   * turns out damaged while rendering.
   */
  damagedNodes: Map<string, NodeRef[]>;
  /**
   * The path left a (top-level) Check source by Damaged: the finish nodes after it are on
   * `nodes` and run without anything rendered or written. Null otherwise.
   */
  sourceDamagedAt: SourceDamagedAt | null;
  /** Keyed by `${workflowPath.join('/')}/${nodeId}` of the data node. */
  data: DataMemo;
  /** The `seq` the build phase continues with. */
  nextSeq: number;
};

/** What a size gate does when it fails: the actions behind its `else` and where they sit. */
export interface GateBranch {
  nodeId: string;
  /** The gate's size-gate action in `actions`. */
  actionIndex: number;
  /** Notifications and other non-writing steps, in order; never replace or move-copy. */
  elseActions: EngineFinishAction[];
  elsePath: PathStep[];
  /** Approval only: the notify steps behind Waiting, in order (empty for a size gate). */
  waitingActions: EngineFinishAction[];
  waitingPath: PathStep[];
}

/** What a Render does when the source turns out damaged: the steps behind its Damaged. */
export interface DamagedBranch {
  nodeId: string;
  /** The Render's render action in `actions`. */
  actionIndex: number;
  /** Notifications and other non-writing steps, in order; never render, gate or write. */
  actions: EngineFinishAction[];
  path: PathStep[];
}

export type WalkResult =
  | {
      kind: 'built';
      model: BuildModel;
      actions: EngineFinishAction[];
      gates: GateBranch[];
      /**
       * The Damaged side of the Render on the path; null when its Quality check is off, its
       * Damaged is unconnected, or the path has no running Render.
       */
      damaged: DamagedBranch | null;
      /**
       * The path left a Check source by Damaged: `actions` are the (non-writing) finish steps
       * after it; nothing is rendered. Null otherwise.
       */
      sourceDamagedAt: SourceDamagedAt | null;
      path: PathStep[];
      /** Video streams an `auto` Encode video put on an encoder; the main path only. */
      autoPicks: AutoPick[];
    }
  | WalkFailure;
