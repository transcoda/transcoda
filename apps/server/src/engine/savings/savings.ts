// Likely savings: about how much space a workflow would save if it ran on a library's files now.
// Each file is walked as a dry run walks it, from its stored probe (no encode, no write, no
// probe), and each file the workflow would encode gets the range of the measured results of its
// class (ratios.ts). It runs in the background, a slice at a time, so a library of tens of
// thousands of files never holds up the server; see docs/likely-savings.md.
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import type { SavingsEstimate, SavingsResult, StatCount } from '@transcoda/contract';
import type { HookContextBase } from '@transcoda/sdk';
import type { Issue, WorkflowGraph } from '@transcoda/shared';
import type { Database } from '../../db/open.ts';
import {
  listMeasuredResults,
  listSavingsFileIds,
  readSavingsFiles,
} from '../../db/repos/library-savings.ts';
import { findWorkflow } from '../../db/repos/workflows.ts';
import type { ScriptRunner } from '../../nodes/core-tools.ts';
import type { NodeRegistry } from '../../nodes/registry.ts';
import type { Logger } from '../../platform/logger.ts';
import type { WorkflowService } from '../../workflows/service.ts';
import { type EstimateWalk, estimateRegistry, fileOutcome } from './file-outcome.ts';
import {
  classKey,
  MEASURED_LIMIT,
  MIN_RESULTS,
  type RatioClass,
  ratioTable,
  savingAt,
} from './ratios.ts';
import type { EncodeSignature } from './signature.ts';

export interface SavingsDeps {
  db: Database;
  registry: NodeRegistry;
  workflows: Pick<WorkflowService, 'loadForRun' | 'resolvePinnedChild'>;
  /** What Encode video's `auto` may pick from, as a real job's walk sees it. */
  capabilities(): HookContextBase['capabilities'];
  now(): Date;
  log: Logger;
  /** Files read from the database at a time (default 200). */
  batchSize?: number;
  /** How long the walk runs before it lets the server do other work (default 20 ms). */
  sliceMs?: number;
  /** Runs Script node code for the estimate (absent: Script nodes take their error output). */
  scripts?: ScriptRunner;
}

/** What one estimate walks: a workflow version, ready to run, on a library. */
export interface EstimateInput {
  libraryId: string;
  workflowId: string;
  version: number;
  graph: WorkflowGraph;
}

/** The most "could not tell" reasons a result lists. */
const REASONS_SHOWN = 5;

class Canceled extends Error {}

const zero = (): StatCount => ({ files: 0, bytes: 0 });
function bump(c: StatCount, size: number): void {
  c.files += 1;
  c.bytes += size;
}

interface ClassTally {
  source: { codec: string; resolution: string | null };
  signature: EncodeSignature;
  ratios: RatioClass | undefined;
  count: StatCount;
  low: number;
  middle: number;
  high: number;
}

/**
 * The estimate itself: every listed file of the library, a batch at a time, with the event loop
 * given back every `sliceMs`. `onProgress` hears the files done so far; an aborted `signal`
 * stops it between files (it throws).
 */
export async function estimateSavings(
  deps: SavingsDeps,
  input: EstimateInput,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
): Promise<SavingsResult> {
  const { db } = deps;
  const batchSize = deps.batchSize ?? 200;
  const sliceMs = deps.sliceMs ?? 20;
  const ids = listSavingsFileIds(db, input.libraryId);
  onProgress(0, ids.length);
  const measured = listMeasuredResults(db, MEASURED_LIMIT);
  const table = ratioTable(measured);
  const walk: EstimateWalk = {
    db,
    graph: input.graph,
    workflowId: input.workflowId,
    version: input.version,
    ...(deps.scripts ? { scripts: deps.scripts } : {}),
    deps: {
      registry: estimateRegistry(deps.registry),
      resolveChild: (id, version, overrides) =>
        deps.workflows.resolvePinnedChild(id, version, overrides),
      now: deps.now,
      onTrace: () => {},
      capabilities: deps.capabilities(),
      log: () => {},
    },
  };

  const counts = {
    files: zero(),
    unread: zero(),
    alreadyProcessed: zero(),
    noReplace: zero(),
    tracksOnly: zero(),
    unknown: zero(),
    encode: zero(),
    estimated: zero(),
  };
  const reasons = new Map<string, number>();
  const classes = new Map<string, ClassTally>();
  let slice = performance.now();
  for (let at = 0; at < ids.length; at += batchSize) {
    for (const file of readSavingsFiles(db, ids.slice(at, at + batchSize))) {
      const size = file.sizeBytes;
      bump(counts.files, size);
      const outcome = await fileOutcome(walk, file);
      switch (outcome.kind) {
        case 'unread':
          bump(counts.unread, size);
          break;
        case 'already-processed':
          bump(counts.alreadyProcessed, size);
          break;
        case 'no-replace':
          bump(counts.noReplace, size);
          break;
        case 'tracks-only':
          bump(counts.tracksOnly, size);
          break;
        case 'unknown':
          bump(counts.unknown, size);
          reasons.set(outcome.reason, (reasons.get(outcome.reason) ?? 0) + 1);
          break;
        case 'encode': {
          bump(counts.encode, size);
          const key = classKey(outcome.source, outcome.signature);
          let c = classes.get(key);
          if (!c) {
            c = {
              source: outcome.source,
              signature: outcome.signature,
              ratios: table.get(key),
              count: zero(),
              low: 0,
              middle: 0,
              high: 0,
            };
            classes.set(key, c);
          }
          bump(c.count, size);
          const q = c.ratios?.quartiles;
          if (q) {
            bump(counts.estimated, size);
            const min = outcome.minSavingPercent;
            // A larger ratio saves less: the low end comes from the 75th percentile.
            c.low += savingAt(size, q.q3, min);
            c.middle += savingAt(size, q.median, min);
            c.high += savingAt(size, q.q1, min);
          }
          break;
        }
      }
      if (performance.now() - slice >= sliceMs) {
        await yieldToLoop();
        slice = performance.now();
        if (signal.aborted) throw new Canceled();
      }
    }
    // Files that went away since the list was read count as done.
    onProgress(Math.min(ids.length, at + batchSize), ids.length);
    if (signal.aborted) throw new Canceled();
  }

  const list = [...classes.values()].sort(
    (a, b) => b.count.bytes - a.count.bytes || b.count.files - a.count.files,
  );
  const estimatedClasses = list.filter((c) => c.ratios?.quartiles);
  const sum = (pick: (c: ClassTally) => number) =>
    Math.round(estimatedClasses.reduce((s, c) => s + pick(c), 0));
  return {
    ...counts,
    unknownReasons: [...reasons]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, REASONS_SHOWN)
      .map(([reason, files]) => ({ reason, files })),
    saving:
      counts.estimated.files === 0
        ? null
        : { low: sum((c) => c.low), middle: sum((c) => c.middle), high: sum((c) => c.high) },
    classes: list.map((c) => {
      const q = c.ratios?.quartiles ?? null;
      return {
        sourceCodec: c.source.codec,
        resolution: c.source.resolution,
        encoder: c.signature.encoder,
        settings: c.signature.settings,
        results: c.ratios?.ratios.length ?? 0,
        ratio: q ? { low: q.q1, middle: q.median, high: q.q3 } : null,
        ...c.count,
        saving: q
          ? { low: Math.round(c.low), middle: Math.round(c.middle), high: Math.round(c.high) }
          : null,
      };
    }),
    measured: measured.length,
    minResults: MIN_RESULTS,
  };
}

interface Run {
  estimate: SavingsEstimate;
  abort: AbortController;
  /** Ends the estimate in `state`, once (the first call wins). */
  finish(state: SavingsEstimate['state']): void;
}

export type StartResult =
  | { kind: 'ok'; estimate: SavingsEstimate }
  | { kind: 'not-found' }
  | { kind: 'invalid'; issues: Issue[] };

/**
 * The estimates, one per library, kept in memory: a new one for a library replaces (and stops)
 * the one before. Nothing is stored; a restart forgets them.
 */
export class SavingsService {
  private readonly runs = new Map<string, Run>();

  constructor(private readonly deps: SavingsDeps) {}

  /**
   * Starts estimating what `workflowId` would save on the library: its active version, or its
   * newest when it is not active (what a dry run of it would use).
   */
  start(libraryId: string, workflowId: string): StartResult {
    const workflow = findWorkflow(this.deps.db, workflowId);
    if (workflow?.kind !== 'workflow') return { kind: 'not-found' };
    const version = workflow.activeVersion ?? workflow.currentVersion;
    const loaded = this.deps.workflows.loadForRun(workflowId, version);
    if (loaded.kind === 'missing') return { kind: 'not-found' };
    if (loaded.kind === 'invalid') return { kind: 'invalid', issues: loaded.issues };
    this.cancel(libraryId);
    const estimate: SavingsEstimate = {
      workflow: { id: workflowId, name: workflow.name, version },
      state: 'running',
      startedAt: this.deps.now().toISOString(),
      finishedAt: null,
      progress: { done: 0, total: 0 },
      error: null,
      result: null,
    };
    const run: Run = { estimate, abort: new AbortController(), finish: () => {} };
    this.runs.set(libraryId, run);
    const input = { libraryId, workflowId, version, graph: loaded.graph };
    const finish = (state: SavingsEstimate['state'], patch: Partial<SavingsEstimate> = {}) => {
      // A cancel has finished it already.
      if (estimate.state !== 'running') return;
      Object.assign(estimate, { state, finishedAt: this.deps.now().toISOString(), ...patch });
    };
    run.finish = finish;
    void estimateSavings(this.deps, input, run.abort.signal, (done, total) => {
      estimate.progress = { done, total };
    }).then(
      (result) => finish('done', { result }),
      (err: unknown) => {
        if (err instanceof Canceled) return finish('canceled');
        const message = err instanceof Error ? err.message : String(err);
        this.deps.log.warn({ msg: 'savings estimate failed', library: libraryId, error: message });
        finish('failed', { error: message });
      },
    );
    return { kind: 'ok', estimate: { ...estimate } };
  }

  /** The library's estimate, running or finished; null when none was made since the start. */
  get(libraryId: string): SavingsEstimate | null {
    const run = this.runs.get(libraryId);
    return run ? structuredClone(run.estimate) : null;
  }

  /** Stops the library's running estimate; false when none is running. */
  cancel(libraryId: string): boolean {
    const run = this.runs.get(libraryId);
    if (run?.estimate.state !== 'running') return false;
    run.abort.abort();
    run.finish('canceled');
    return true;
  }

  /** Stops every running estimate (shutdown). */
  stop(): void {
    for (const id of this.runs.keys()) this.cancel(id);
  }
}
