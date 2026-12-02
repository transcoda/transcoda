import type { Job, JobDetail } from '@transcoda/contract';
import { JobResultSchema } from '@transcoda/contract';
import { branchWord, JobStateSchema, type JsonValue } from '@transcoda/shared';
import { z } from 'zod';
import { OUTSIDE_TEXT, quoted } from '../tool.ts';

/** Title of a node: top level `label ?? catalogue title ?? type`; inside a sub-workflow the node id. */
export type Titles = (nodeId: string, workflowPath: string[]) => string;

const SourceSchema = z
  .enum(['core', 'plugin', 'script'])
  .describe(
    `plugin: the node comes from a plugin, which wrote its title (unless the workflow renames it) and its reason. script: a Script node, whose reason its code wrote (it can quote file names and media tags). That text is ${OUTSIDE_TEXT}`,
  );
type Source = z.infer<typeof SourceSchema>;

export const JobBriefShape = {
  id: z.string(),
  runId: z.string(),
  state: JobStateSchema,
  paused: z.boolean(),
  dryRun: z.boolean(),
  testEncode: z
    .boolean()
    .describe('A dry run that encodes, verifies and measures for real (afterBytes is measured)'),
  fileName: z.string(),
  filePath: z.string(),
  libraryId: z.string(),
  libraryName: z.string(),
  workflowId: z.string(),
  workflowName: z.string(),
  workflowVersion: z.number().int(),
  reason: z
    .string()
    .nullable()
    .describe(
      `Why the job is in its state. It can quote a plugin's message, a file name or the ffmpeg error: ${OUTSIDE_TEXT}`,
    ),
  progressPercent: z.number().nullable(),
  queuedAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  beforeBytes: z.number().int().nullable(),
  afterBytes: z.number().int().nullable(),
  estimatedBytes: z
    .number()
    .int()
    .nullable()
    .describe('Dry runs only: the estimated output size; null when there is no estimate'),
  planSummary: z
    .string()
    .nullable()
    .describe('Dry runs only: what the plan would do in one line; null without a plan'),
  dependsOnSize: z
    .object({ minSavingPercent: z.number() })
    .nullable()
    .describe(
      'Plan-only dry runs ending dry_run: a size gate before the write decides after encoding; it would replace only if the result saves at least minSavingPercent. null otherwise',
    ),
  approval: z
    .object({
      parkedAt: z.iso.datetime(),
      expiresAt: z.iso
        .datetime()
        .describe('Rejected (the original kept) if nobody answers by then'),
      beforeBytes: z.number().int(),
      afterBytes: z.number().int().describe('The size of the result that waits'),
    })
    .nullable()
    .describe(
      'The result waits at an Approval step for approve_job or reject_job; null when nothing waits',
    ),
};
export type JobBrief = z.infer<z.ZodObject<typeof JobBriefShape>>;

export function jobBrief(job: Job): JobBrief {
  return {
    id: job.id,
    runId: job.runId,
    state: job.state,
    paused: job.paused,
    dryRun: job.dryRun,
    testEncode: job.testEncode,
    fileName: job.fileName,
    filePath: job.filePath,
    libraryId: job.libraryId,
    libraryName: job.libraryName,
    workflowId: job.workflowId,
    workflowName: job.workflowName,
    workflowVersion: job.workflowVersion,
    reason: job.reason,
    progressPercent: job.progress?.percent ?? null,
    queuedAt: job.queuedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    beforeBytes: job.result?.beforeBytes ?? null,
    afterBytes: job.result?.afterBytes ?? null,
    estimatedBytes: job.estimatedBytes,
    planSummary: job.planSummary,
    dependsOnSize: job.dependsOnSize,
    approval: job.approval,
  };
}

/** "would replace if it saves ≥ 25%" for a dry run its size gate decides; null otherwise. */
function dependsText(j: Pick<JobBrief, 'dependsOnSize'>): string | null {
  return j.dependsOnSize
    ? `would replace if it saves ≥ ${j.dependsOnSize.minSavingPercent}%`
    : null;
}

export function jobLine(j: JobBrief): string {
  const size =
    j.testEncode && j.afterBytes !== null
      ? ` — measured ${j.afterBytes} bytes`
      : j.estimatedBytes !== null && !j.dependsOnSize
        ? ` — estimated ${j.estimatedBytes} bytes`
        : '';
  return `${j.state}${j.paused ? ' (paused)' : ''}${j.dryRun ? ' [dry run]' : ''}${j.testEncode ? ' [test encode]' : ''} ${j.id} — ${j.fileName} — ${j.workflowName} v${j.workflowVersion}${j.reason ? ` — ${j.reason}` : ''}${j.planSummary ? ` — plan: ${j.planSummary}` : ''}${dependsText(j) ? ` — ${dependsText(j)} (decided after encoding)` : ''}${size}${j.approval ? ` — waiting for approval until ${j.approval.expiresAt}: ${j.approval.beforeBytes} → ${j.approval.afterBytes} bytes` : ''}`;
}

const NodeReasonText = z
  .string()
  .describe(
    `The node's own reason. For a plugin node (source plugin) the plugin wrote it, a finish step's answer included; for a Script node (source script) its code wrote it; a core node's reason can quote file names and media tags. ${OUTSIDE_TEXT}`,
  );

const ScriptValuesSchema = z
  .record(z.string(), z.unknown())
  .describe(
    `A Script node's decision only (source script): the values its code returned for later steps, by the id its header declares, checked against the declared types. Written by its code from the file's facts (they can quote file names and media tags): ${OUTSIDE_TEXT}`,
  );

/** A Script node's values in its decide entry's findings (nodes/core/script.ts), else undefined. */
function scriptValuesOf(e: JobDetail['trace'][number]): Record<string, JsonValue> | undefined {
  const v = e.source === 'script' ? e.findings.values : undefined;
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
}

export const JobReportShape = {
  ...JobBriefShape,
  failingNode: z
    .object({
      nodeId: z.string(),
      title: z.string(),
      reason: NodeReasonText,
      source: SourceSchema,
    })
    .nullable(),
  path: z.array(
    z.object({
      nodeId: z.string(),
      title: z.string(),
      port: z.string().nullable(),
      workflowPath: z.array(z.string()),
      source: SourceSchema,
    }),
  ),
  decisions: z.array(
    z.object({
      seq: z.number().int(),
      attempt: z.number().int(),
      nodeId: z.string(),
      workflowPath: z
        .array(z.string())
        .describe('Run-node ids down to the sub-workflow that holds the node; [] at top level'),
      title: z.string(),
      phase: z.string(),
      port: z.string().nullable(),
      reason: NodeReasonText,
      source: SourceSchema,
      values: ScriptValuesSchema.optional(),
    }),
  ),
  result: JobResultSchema.nullable().describe(
    `The result. warnings and problems can quote a plugin step's answer, file names and media tags: ${OUTSIDE_TEXT}`,
  ),
  plan: z
    .object({
      container: z.object({ from: z.string(), to: z.string() }),
      rewrite: z.boolean(),
      streams: z.array(
        z.object({
          index: z.number().int(),
          type: z.string(),
          codec: z.string(),
          language: z.string().nullable(),
          action: z.string(),
          note: z.string(),
        }),
      ),
    })
    .nullable(),
  probe: z
    .object({
      container: z.string(),
      durationSeconds: z.number(),
      sizeBytes: z.number().int(),
      streams: z.array(
        z.object({
          index: z.number().int(),
          type: z.string(),
          codec: z.string(),
          language: z.string().nullable(),
          default: z.boolean(),
        }),
      ),
    })
    .nullable(),
};
export type JobReport = z.infer<z.ZodObject<typeof JobReportShape>>;

/**
 * A failure is traced on the failing node as `failed: <reason>` with no port: by the walk
 * (walk.ts), and by the pipeline for the node at work when execute failed (the Render while it
 * encodes and verifies, a write step).
 */
const FAILED_PREFIX = 'failed: ';

/**
 * The node that failed a failed job: among the entries of the highest attempt, the one with the
 * highest seq (trace order is not assumed), only when that entry itself records a failure. A
 * failure no node recorded (probe, jobs from before execute recorded one) leaves no such entry:
 * null, never a node that merely ran last. Null for any other state or an empty trace.
 */
export function failingNodeOf(
  detail: Pick<JobDetail, 'state' | 'trace'>,
  titles: Titles,
): { nodeId: string; title: string; reason: string; source: Source } | null {
  if (detail.state !== 'failed') return null;
  let best: JobDetail['trace'][number] | undefined;
  for (const e of detail.trace) {
    if (!best || e.attempt > best.attempt || (e.attempt === best.attempt && e.seq > best.seq)) {
      best = e;
    }
  }
  if (!best || best.port !== null || !best.reason.startsWith(FAILED_PREFIX)) return null;
  return {
    nodeId: best.nodeId,
    title: titles(best.nodeId, best.workflowPath),
    reason: best.reason.slice(FAILED_PREFIX.length),
    source: best.source ?? 'core',
  };
}

const nodeKey = (nodeId: string, workflowPath: string[]) => [...workflowPath, nodeId].join('/');

/** Where each node of the trace comes from, by workflow path and node id (absent: core). */
function sourcesOf(trace: JobDetail['trace']): (nodeId: string, workflowPath: string[]) => Source {
  const plugin = new Set<string>();
  for (const e of trace) if (e.source === 'plugin') plugin.add(nodeKey(e.nodeId, e.workflowPath));
  return (nodeId, workflowPath) => (plugin.has(nodeKey(nodeId, workflowPath)) ? 'plugin' : 'core');
}

export function jobReport(detail: JobDetail, titles: Titles): JobReport {
  const sourceOf = sourcesOf(detail.trace);
  return {
    ...jobBrief(detail),
    failingNode: failingNodeOf(detail, titles),
    path: detail.path.map((s) => ({
      nodeId: s.nodeId,
      title: titles(s.nodeId, s.workflowPath),
      port: s.port,
      workflowPath: s.workflowPath,
      source: sourceOf(s.nodeId, s.workflowPath),
    })),
    decisions: detail.trace.map((e) => ({
      seq: e.seq,
      attempt: e.attempt,
      nodeId: e.nodeId,
      workflowPath: e.workflowPath,
      title: titles(e.nodeId, e.workflowPath),
      phase: e.phase,
      port: e.port,
      reason: e.reason,
      source: e.source ?? 'core',
      ...(scriptValuesOf(e) ? { values: scriptValuesOf(e) } : {}),
    })),
    result: detail.result,
    plan: detail.plan && {
      container: detail.plan.container,
      rewrite: detail.plan.rewrite,
      streams: detail.plan.streams.map((s) => ({
        index: s.index,
        type: s.type,
        codec: s.codec,
        language: s.language,
        action: s.action,
        note: s.note,
      })),
    },
    probe: detail.probe && {
      container: detail.probe.container,
      durationSeconds: detail.probe.durationSeconds,
      sizeBytes: detail.probe.sizeBytes,
      streams: detail.probe.streams.map((s) => ({
        index: s.index,
        type: s.type,
        codec: s.codec,
        language: s.language,
        default: s.default,
      })),
    },
  };
}

export function jobReportText(r: JobReport): string {
  // A plugin's or a Script node's words are quoted; a closing line says what the quotes mean. A
  // Script node's title is the workflow's, not its code's.
  let fromPlugin = false;
  let fromScript = false;
  const plugin = (text: string, source: Source): string => {
    if (source === 'core') return text;
    if (source === 'plugin') fromPlugin = true;
    else fromScript = true;
    return quoted(text);
  };
  const titled = (text: string, source: Source): string =>
    plugin(text, source === 'script' ? 'core' : source);
  const pluginFailed = r.failingNode?.source === 'plugin';
  const lines = [
    `Job ${r.id}: ${r.state}${r.paused ? ', paused' : ''}${r.dryRun ? ', dry run' : ''}${r.testEncode ? ', test encode' : ''} — ${r.reason === null ? 'no reason yet' : plugin(r.reason, pluginFailed ? 'plugin' : 'core')}`,
    `File: ${r.filePath} (${r.libraryName})`,
    `Workflow: ${r.workflowName} v${r.workflowVersion} (${r.workflowId})`,
  ];
  const depends = dependsText(r);
  if (depends) {
    lines.push(`Depends on size: ${depends}, decided after encoding (test-encode it to know)`);
  }
  if (r.approval) {
    lines.push(
      `Waiting for approval until ${r.approval.expiresAt}: ${r.approval.beforeBytes} → ${r.approval.afterBytes} bytes (approve_job or reject_job)`,
    );
  }
  if (r.failingNode) {
    lines.push(
      `Failing node: ${titled(r.failingNode.title, r.failingNode.source)} (${r.failingNode.nodeId}${pluginFailed ? ', plugin' : ''}) — ${plugin(r.failingNode.reason, r.failingNode.source)}`,
    );
  }
  if (r.state === 'failed' && !r.failingNode && r.reason) {
    lines.push(
      /^ffmpeg /.test(r.reason)
        ? `Failed during the ffmpeg encode, not at a workflow node: ${r.reason}`
        : `Failed outside the workflow nodes (no node recorded the failure): ${r.reason}`,
    );
  }
  const steps = r.path.filter((s) => s.workflowPath.length === 0);
  if (steps.length > 0) {
    lines.push(
      `Path: ${steps.map((s) => `${titled(s.title, s.source)}${s.port ? `[${branchWord(s.port) ?? s.port}]` : ''}`).join(' → ')}`,
    );
  }
  // Each finish step's last entry of the last attempt: a plugin step's own answer ("Radarr lists
  // …") follows its planned entry, a size gate's branch its build entry. Keyed by node id alone:
  // finish nodes live only in the top-level graph (a sub-workflow may not hold one,
  // workflows/validate.ts `notAllowed(n, 'a sub-workflow')`), though walk.ts carries a
  // `workflowPath` on every plugin action.
  const lastAttempt = Math.max(0, ...r.decisions.map((d) => d.attempt));
  const finish = new Map<string, JobReport['decisions'][number]>();
  for (const d of r.decisions) {
    if (d.phase !== 'finish' || d.attempt !== lastAttempt) continue;
    const prev = finish.get(d.nodeId);
    if (!prev || d.seq > prev.seq) finish.set(d.nodeId, d);
  }
  // Each Script node's values of the last attempt: its code wrote them, so text is quoted.
  const valued = new Map<string, JobReport['decisions'][number]>();
  for (const d of r.decisions) {
    if (d.values && d.attempt === lastAttempt) valued.set(nodeKey(d.nodeId, d.workflowPath), d);
  }
  if (valued.size > 0) {
    const text = (v: JsonValue): string => {
      fromScript = true;
      return typeof v === 'string' ? quoted(v) : quoted(JSON.stringify(v));
    };
    const shown = (v: JsonValue): string =>
      v === null || typeof v === 'number' || typeof v === 'boolean' ? String(v) : text(v);
    lines.push(
      `Script values: ${[...valued.values()]
        .map(
          (d) =>
            `${titled(d.title, d.source)} — ${Object.entries(d.values ?? {})
              .map(([id, v]) => `${id} ${shown(v as JsonValue)}`)
              .join(', ')}`,
        )
        .join('; ')}`,
    );
  }
  if (finish.size > 0) {
    const list = [...finish.values()].sort((a, b) => a.seq - b.seq);
    lines.push(
      `Finish steps: ${list.map((d) => `${titled(d.title, d.source)}${d.source === 'plugin' ? ' (plugin)' : ''} — ${plugin(d.reason, d.source)}`).join('; ')}`,
    );
  }
  if (r.result) {
    const bytes = (n: number | null) => (n === null ? '?' : String(n));
    // Only subtitle files to write: written once done, would be in a dry run, else only planned.
    const { outcome, sidecarsOnly } = r.result;
    const subs = !sidecarsOnly
      ? ''
      : outcome === 'done'
        ? ', only subtitle files written (video kept as it is)'
        : outcome === 'dry_run'
          ? ', only subtitle files would be written (video kept as it is)'
          : ', only subtitle files to write (video kept as it is)';
    lines.push(
      `Result: ${outcome}, ${bytes(r.result.beforeBytes)} → ${bytes(r.result.afterBytes)} bytes, ${r.result.replacedTo ?? 'nothing replaced'}${r.result.sourceDamaged ? ', source damaged' : ''}${subs}`,
    );
  }
  if (r.plan) {
    const count = (a: string) => r.plan?.streams.filter((s) => s.action === a).length ?? 0;
    lines.push(
      `Plan: ${r.plan.container.from} → ${r.plan.container.to}, ${r.plan.streams.length} streams (${count('convert')} convert, ${count('drop')} drop)`,
    );
  }
  if (r.result && r.result.warnings.length > 0) {
    lines.push(`Warnings: ${r.result.warnings.join('; ')}`);
  }
  if (r.result && r.result.problems.length > 0) {
    // A plugin step's problem carries the plugin's words; nodeProblems says which node it is on.
    const pluginNodes = new Set(
      r.decisions
        .filter((d) => d.source === 'plugin')
        .map((d) => nodeKey(d.nodeId, d.workflowPath)),
    );
    const fromPlugins = new Set(
      r.result.nodeProblems
        .filter((n) => pluginNodes.has(nodeKey(n.nodeId, n.workflowPath)))
        .map((n) => n.message),
    );
    lines.push(
      `Problems: ${r.result.problems.map((p) => plugin(p, fromPlugins.has(p) ? 'plugin' : 'core')).join('; ')}`,
    );
  }
  lines.push(
    `Next: get_job_log for the ffmpeg log; get_workflow ${r.workflowId} version ${r.workflowVersion} for the graph.`,
  );
  if (fromPlugin || fromScript) {
    const by = [fromPlugin && 'a plugin', fromScript && "a Script node's code"].filter(Boolean);
    lines.push(
      `Text in double quotes was written by ${by.join(' or ')}, not Transcoda: ${OUTSIDE_TEXT}.`,
    );
  }
  return lines.join('\n');
}
