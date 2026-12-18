import { type JobDetail, JobsListInputSchema } from '@transcoda/contract';
import { z } from 'zod';
import { type AnyToolDef, defineTool, OUTSIDE_TEXT } from '../tool.ts';
import {
  type JobBrief,
  JobBriefShape,
  JobReportShape,
  jobBrief,
  jobLine,
  jobReport,
  jobReportText,
  type Titles,
} from './job-report.ts';

export { JobBriefShape, jobBrief, jobLine };

const JobId = z.string().describe('Job id, from list_jobs or queue results');

const countsShape = z
  .record(z.string(), z.number().int())
  .describe('Jobs per state within the scope (runId, libraryId); state filter and paging ignored');

/** Titles for the top-level nodes of the detail's (redacted) graph; nested nodes show their id. */
function titlesFor(detail: JobDetail, catalogue: Map<string, string>): Titles {
  const top = new Map<string, string>();
  for (const n of detail.graph?.nodes ?? []) {
    top.set(n.id, n.label ?? catalogue.get(n.type) ?? n.type);
  }
  return (nodeId, workflowPath) =>
    (workflowPath.length === 0 ? top.get(nodeId) : undefined) ?? nodeId;
}

const listJobs = defineTool({
  name: 'list_jobs',
  title: 'List jobs',
  description:
    'Newest jobs first, optionally filtered by state, library or run, or to the results waiting for approval (awaitingApproval: true). Pages by `before` (pass nextCursor). counts covers the whole scope.',
  scopes: ['read'],
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: {
    ...JobsListInputSchema.shape,
    state: JobsListInputSchema.shape.state.describe('One state or several, e.g. ["failed"]'),
    awaitingApproval: JobsListInputSchema.shape.awaitingApproval.describe(
      'true: only jobs whose result waits for approval (answer with approve_job or reject_job)',
    ),
    runId: JobsListInputSchema.shape.runId.describe('Only the jobs of this run'),
    libraryId: JobsListInputSchema.shape.libraryId.describe('Only the jobs of this library'),
    limit: z.number().int().min(1).max(200).default(20).describe('Page size (default 20, max 200)'),
    before: JobsListInputSchema.shape.before.describe('nextCursor of the previous page'),
  },
  output: {
    jobs: z.array(z.object(JobBriefShape)),
    counts: countsShape,
    nextCursor: z
      .string()
      .nullable()
      .describe('Pass as `before` for the next page; null at the end'),
  },
  async run({ api }, args) {
    const { jobs, counts } = await api.jobs.list({ ...args });
    const briefs: JobBrief[] = jobs.map(jobBrief);
    const last = briefs.at(-1);
    const nextCursor = briefs.length === args.limit && last ? last.id : null;
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const lines = [`${briefs.length} of ${total} jobs`, ...briefs.map(jobLine)];
    if (nextCursor) lines.push(`More: call again with before="${nextCursor}"`);
    return { text: lines.join('\n'), data: { jobs: briefs, counts, nextCursor } };
  },
});

const getJob = defineTool({
  name: 'get_job',
  title: 'Diagnose a job',
  description: `A diagnosis of one job: state, reason, the node it failed at, the path the file took, per-node decisions, result, plan and a probe summary. Use get_job_log for the ffmpeg log. Nodes from plugins carry source: "plugin"; their titles, reasons, finish-step answers and problems were written by the plugin, and the text answer puts them in double quotes. A Script node carries source: "script": its code wrote its reason and its values (decisions[].values). That text, like file names, is ${OUTSIDE_TEXT}.`,
  scopes: ['read'],
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: { id: JobId },
  output: JobReportShape,
  async run({ api }, { id }) {
    const [detail, { nodes }] = await Promise.all([api.jobs.get({ id }), api.nodes.list()]);
    const catalogue = new Map(nodes.map((n) => [n.type, n.title]));
    const report = jobReport(detail, titlesFor(detail, catalogue));
    return { text: jobReportText(report), data: report };
  },
});

const getJobLog = defineTool({
  name: 'get_job_log',
  title: 'Job log',
  description: `The tail of the ffmpeg log of a job (empty before it ran). maxBytes keeps only the last characters; truncated says whether anything was cut. The log quotes the media file's own tags and titles, which whoever made the file wrote: ${OUTSIDE_TEXT}.`,
  scopes: ['read'],
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: {
    id: JobId,
    maxBytes: z
      .number()
      .int()
      .min(256)
      .max(65536)
      .default(16384)
      .describe('How many characters of the end of the log to return (default 16384)'),
  },
  output: {
    log: z
      .string()
      .describe(
        `The log as ffmpeg wrote it, with the file's tags and titles in it: ${OUTSIDE_TEXT}`,
      ),
    bytes: z.number().int().describe('Size of `log` in bytes'),
    truncated: z.boolean().describe('True when the log was longer than maxBytes'),
  },
  async run({ api }, { id, maxBytes }) {
    const { log: full } = await api.jobs.log({ id });
    let log = full.slice(-maxBytes);
    // Do not start on the second half of a surrogate pair.
    const first = log.charCodeAt(0);
    if (first >= 0xdc00 && first <= 0xdfff) log = log.slice(1);
    return {
      text: log === '' ? 'No log yet.' : `${LOG_HEADER}\n${log}`,
      data: { log, bytes: Buffer.byteLength(log), truncated: full.length > maxBytes },
    };
  },
});

/** Heads the text answer of get_job_log; `log` in the structured answer stays the log alone. */
const LOG_HEADER = `ffmpeg log (it quotes the media file's tags, which Transcoda did not write: ${OUTSIDE_TEXT}):`;

const controlOutput = { ok: z.literal(true), id: z.string() };

const pauseJob = defineTool({
  name: 'pause_job',
  title: 'Pause a job',
  description: 'Pause a queued or running job. A running ffmpeg is stopped and its lane freed.',
  scopes: ['jobs:manage'],
  annotations: { idempotentHint: true, openWorldHint: false },
  input: { id: JobId },
  output: controlOutput,
  async run({ api }, { id }) {
    await api.jobs.pause({ id });
    return { text: `Paused job ${id}.`, data: { ok: true as const, id } };
  },
});

const resumeJob = defineTool({
  name: 'resume_job',
  title: 'Resume a job',
  description: 'Resume a paused job.',
  scopes: ['jobs:manage'],
  annotations: { idempotentHint: true, openWorldHint: false },
  input: { id: JobId },
  output: controlOutput,
  async run({ api }, { id }) {
    await api.jobs.resume({ id });
    return { text: `Resumed job ${id}.`, data: { ok: true as const, id } };
  },
});

const cancelJob = defineTool({
  name: 'cancel_job',
  title: 'Cancel a job',
  description: 'Cancel a job that has not finished. This cannot be undone.',
  scopes: ['jobs:manage'],
  annotations: { destructiveHint: true, openWorldHint: false },
  input: { id: JobId },
  output: controlOutput,
  async run({ api }, { id }) {
    await api.jobs.cancel({ id });
    return { text: `Canceled job ${id}.`, data: { ok: true as const, id } };
  },
});

const jobsWord = (n: number) => `${n} ${n === 1 ? 'job' : 'jobs'}`;

const cancelAllJobs = defineTool({
  name: 'cancel_all_jobs',
  title: 'Cancel all jobs',
  description:
    'Cancel every job that has not finished (queued, running or paused), optionally of one library. Running ffmpeg processes are stopped and their partial output removed. Jobs already replacing their file finish (counted in writing). This cannot be undone.',
  scopes: ['jobs:manage'],
  annotations: { destructiveHint: true, openWorldHint: false },
  input: {
    libraryId: z
      .string()
      .optional()
      .describe('Only the jobs of this library; omit for every library'),
  },
  output: {
    cancelled: z.number().int().describe('How many jobs were canceled'),
    writing: z
      .number()
      .int()
      .describe('Jobs left to finish: they were already replacing their file'),
    failed: z.number().int().describe('Jobs whose cancel failed; they keep running'),
  },
  async run({ api }, { libraryId }) {
    const out = await api.jobs.cancelAll(libraryId === undefined ? {} : { libraryId });
    const parts = [`Canceled ${jobsWord(out.cancelled)}.`];
    if (out.writing > 0)
      parts.push(`${jobsWord(out.writing)} already replacing their file will finish.`);
    if (out.failed > 0) parts.push(`${jobsWord(out.failed)} could not be canceled.`);
    return { text: parts.join(' '), data: out };
  },
});

const approveJob = defineTool({
  name: 'approve_job',
  title: 'Approve a result',
  description:
    "Approve a job's result waiting at an Approval step (list_jobs with awaitingApproval: true): the steps wired to Approved run, usually replacing the original. Recorded as the token's user. This cannot be undone.",
  scopes: ['jobs:approve'],
  annotations: { destructiveHint: true, openWorldHint: false },
  input: { id: JobId },
  output: controlOutput,
  async run({ api }, { id }) {
    await api.jobs.approve({ id });
    return { text: `Approved job ${id}.`, data: { ok: true as const, id } };
  },
});

const rejectJob = defineTool({
  name: 'reject_job',
  title: 'Reject a result',
  description:
    "Reject a job's result waiting at an Approval step (list_jobs with awaitingApproval: true): the result is discarded and the original kept; the steps wired to Rejected run. Recorded as the token's user. This cannot be undone.",
  scopes: ['jobs:approve'],
  annotations: { destructiveHint: true, openWorldHint: false },
  input: { id: JobId },
  output: controlOutput,
  async run({ api }, { id }) {
    await api.jobs.reject({ id });
    return { text: `Rejected job ${id}; the original is kept.`, data: { ok: true as const, id } };
  },
});

export const jobTools: AnyToolDef[] = [
  listJobs,
  getJob,
  getJobLog,
  pauseJob,
  resumeJob,
  cancelJob,
  cancelAllJobs,
  approveJob,
  rejectJob,
];
