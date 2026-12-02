import type { NodeInfo } from '@transcoda/contract';
import {
  CHECK_SOURCE_DAMAGED_PORT,
  CHECK_SOURCE_TYPE,
  finishPathAfter,
  finishPhaseRank,
  finishStepFits,
  type PortRef,
  portShown,
  RENDER_DAMAGED_PORT,
  RENDER_TYPE,
  type WorkflowGraph,
  type WorkflowKind,
} from '@transcoda/shared';
import { type Catalog, nodeDef, type PortSpec, type PortType } from '../../hooks/use-catalog.ts';
import { shownOutputs } from './hidden-ports.ts';

export type ConnectionCheck = { ok: true } | { ok: false; reason: string };

function portOf(
  g: WorkflowGraph,
  ref: PortRef,
  side: 'inputs' | 'outputs',
  catalog: Catalog,
): PortSpec | string {
  const node = g.nodes.find((n) => n.id === ref.node);
  if (!node) return 'That node no longer exists';
  const def = nodeDef(catalog, node);
  if (!def) return `Unknown node type ${node.type}`;
  return def[side].find((p) => p.id === ref.port) ?? 'That port does not exist';
}

/** A Damaged output: Render's (while Quality check is on) or Check source's. */
export function isDamagedOutput(type: string, port: string): boolean {
  return (
    (type === RENDER_TYPE && port === RENDER_DAMAGED_PORT) ||
    (type === CHECK_SOURCE_TYPE && port === CHECK_SOURCE_DAMAGED_PORT)
  );
}

/**
 * Whether output `port` of `nodeId` is on a Damaged side: a Damaged output itself, or an output of
 * a finish node whose file comes (through finish nodes only) from a Damaged output. A node whose
 * file input has several connections is on a Damaged side only when every one of them is: the
 * file may come by any of them. Mirrors validate.ts `afterDamaged` / `afterSourceDamaged`, which
 * checks each path on its own.
 */
export function onDamagedSide(
  g: WorkflowGraph,
  nodeId: string,
  port: string,
  catalog: Catalog,
): boolean {
  /** `${node}\0${port}` → the answer; false while being worked out (a cycle is not a Damaged side). */
  const known = new Map<string, boolean>();
  const side = (at: string, leaving: string): boolean => {
    const key = `${at}\0${leaving}`;
    const hit = known.get(key);
    if (hit !== undefined) return hit;
    known.set(key, false);
    const node = g.nodes.find((n) => n.id === at);
    let result = false;
    if (node && isDamagedOutput(node.type, leaving)) result = true;
    else if (node && catalog.byType.get(node.type)?.kind === 'finish') {
      const into = g.edges.filter(
        (e) => e.to.node === at && catalog.portType(node.type, e.to.port) === 'file',
      );
      result = into.length > 0 && into.every((e) => side(e.from.node, e.from.port));
    }
    known.set(key, result);
    return result;
  };
  return side(nodeId, port);
}

/** The editor's live connection rules; cycles are left to the server's `GRAPH_CYCLE`. */
export function checkConnection(
  g: WorkflowGraph,
  from: PortRef,
  to: PortRef,
  catalog: Catalog,
): ConnectionCheck {
  if (from.node === to.node) return { ok: false, reason: "A node can't connect to itself" };
  const out = portOf(g, from, 'outputs', catalog);
  if (typeof out === 'string') return { ok: false, reason: out };
  const input = portOf(g, to, 'inputs', catalog);
  if (typeof input === 'string') return { ok: false, reason: input };
  const source = g.nodes.find((n) => n.id === from.node);
  if (source && out.shownWhen !== undefined && !portShown(out, source.settings)) {
    return { ok: false, reason: hiddenOutputReason(out, catalog.byType.get(source.type)) };
  }
  if (out.type !== input.type) {
    return { ok: false, reason: `Those ports don't match (${out.type} → ${input.type})` };
  }
  // A file input takes any number of connections (branches that never both run merge there); a
  // data input takes one (validate.ts INPUT_MULTIPLE_EDGES).
  if (
    input.type !== 'file' &&
    g.edges.some((e) => e.to.node === to.node && e.to.port === to.port)
  ) {
    return { ok: false, reason: 'That data input is already connected' };
  }
  const target = g.nodes.find((n) => n.id === to.node);
  const targetDef = target && catalog.byType.get(target.type);
  if (targetDef?.damagedOnly === true && !onDamagedSide(g, from.node, from.port, catalog)) {
    return {
      ok: false,
      reason: `${target?.label ?? targetDef.title} can only follow a Damaged output`,
    };
  }
  return { ok: true };
}

/** "That output is only there while Quality check is on" (the setting as the inspector names it). */
function hiddenOutputReason(out: PortSpec, def: NodeInfo | undefined): string {
  const setting = out.shownWhen?.setting ?? '';
  const schema = def?.settingsSchema as
    | { properties?: Record<string, { description?: unknown }> }
    | undefined;
  const described = schema?.properties?.[setting]?.description;
  const name = typeof described === 'string' ? described : setting;
  return out.shownWhen?.equals === true
    ? `That output is only there while ${name} is on`
    : `That output is only there for another ${name}`;
}

/** What may follow an output in the "+" search (#25). */
export type NextRule =
  | { kind: 'any' }
  /**
   * After a finish node: the finish nodes `finishStepFits` accepts on a path whose highest phase
   * passed has rank `minRank` (-1: none) and, with `noWrite` (a gate's else output: the size gate's
   * No, Approval's Rejected), where nothing may render, gate or write; with `notifyOnly`
   * (Approval's Waiting) only notify steps. For the hint: `afterTitle`, the source node as the
   * canvas names it, and `afterOutput`, the output's label when the node shows more than one.
   * `damaged`: on a Damaged side (`damagedOnly` nodes fit there only).
   */
  | {
      kind: 'finish-after';
      minRank: number;
      noWrite: boolean;
      notifyOnly?: boolean;
      afterTitle: string;
      afterOutput?: string;
      damaged?: boolean;
    };

/**
 * What may follow output `port` of node `nodeId`: the path past it as the validator walks it
 * (`finishPathAfter`, from @transcoda/shared, which a server test checks against validate.ts
 * `checkPaths`). After a finish node only finish nodes of the same or a later phase, so after a
 * gate's Yes another gate or Approval too; after a gate's No only the non-writing phases; after
 * Approval's Waiting only the notify phase (the phase-less exclusion below covers its rule that
 * only a step that declares the notify phase fits there); Render
 * never comes after a finish node. A bypassed node runs no hook, so it counts as not a finish
 * node. After a Damaged output (Render's or Check source's) and the finish steps on that side:
 * only non-writing phases, `damagedOnly` nodes included. Anything else: `{ kind: 'any' }`.
 */
export function nextNodeRule(
  g: WorkflowGraph,
  nodeId: string,
  port: string,
  catalog: Catalog,
): NextRule {
  const node = g.nodes.find((n) => n.id === nodeId);
  const def = node && catalog.byType.get(node.type);
  if (!node || !def) return { kind: 'any' };
  const afterTitle = node.label ?? def.title;
  const shown = shownOutputs(def, node);
  const output = shown.length > 1 ? shown.find((p) => p.id === port)?.label : undefined;
  const named = output ? { afterTitle, afterOutput: output } : { afterTitle };
  // After a Damaged output (and the steps on that side) only non-writing finish steps follow.
  if (node.bypassed !== true && onDamagedSide(g, nodeId, port, catalog)) {
    const own = def.kind === 'finish' && def.finishPhase ? finishPhaseRank(def.finishPhase) : 0;
    const minRank = Math.max(finishPhaseRank('library-manager'), own);
    return { kind: 'finish-after', minRank, noWrite: true, ...named, damaged: true };
  }
  if (def.kind !== 'finish' || node.bypassed === true) return { kind: 'any' };
  const path = finishPathAfter(def, port);
  return {
    kind: 'finish-after',
    minRank: path.rank,
    noWrite: path.noWrite,
    ...(path.notifyOnly === true ? { notifyOnly: true } : {}),
    ...named,
  };
}

function fitsRule(n: NodeInfo, rule: NextRule): boolean {
  // A `damagedOnly` node (a plugin's "Replace damaged file") belongs on a Damaged side only.
  if (n.damagedOnly === true && (rule.kind === 'any' || rule.damaged !== true)) return false;
  if (rule.kind === 'any') return true;
  // Stricter than the validator on purpose: where nothing may write, offer only a step that
  // declares a phase (plugin finish steps must declare one, so this only guards odd catalogues).
  if (rule.noWrite && !n.finishPhase) return false;
  return finishStepFits(n, {
    rank: rule.minRank,
    noWrite: rule.noWrite,
    notifyOnly: rule.notifyOnly === true,
  });
}

/**
 * Catalogue nodes with an input of `portType`. A sub-workflow excludes trigger and finish nodes;
 * a main workflow excludes the sub-workflow start/end nodes. With a `rule` (`nextNodeRule`), only
 * the nodes that may follow there. Unavailable nodes stay in the list (the palette shows them
 * disabled with the reason).
 */
export function compatibleTargets(
  catalog: Catalog,
  portType: PortType,
  graphKind: WorkflowKind,
  rule: NextRule = { kind: 'any' },
): NodeInfo[] {
  const excluded: readonly NodeInfo['kind'][] =
    graphKind === 'subworkflow' ? ['trigger', 'finish'] : ['subworkflow-io'];
  return catalog.nodes.filter(
    (n) =>
      !excluded.includes(n.kind) && n.inputs.some((p) => p.type === portType) && fitsRule(n, rule),
  );
}

/** Outputs of `nodeId` with no edge leaving them; empty for a missing or unknown node. */
export function freeOutputs(g: WorkflowGraph, nodeId: string, catalog: Catalog): PortSpec[] {
  const node = g.nodes.find((n) => n.id === nodeId);
  const def = node && catalog.byType.get(node.type);
  if (!def || !node) return [];
  return shownOutputs(def, node).filter(
    (p) => !g.edges.some((e) => e.from.node === nodeId && e.from.port === p.id),
  );
}
