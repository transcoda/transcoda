// The runs the website plays: real jobs (replay.json, recorded by scripts/site-replay/record.ts)
// turned into frames for TraceCanvas, one walk step at a time, the way the job page sees a running
// job: the steps so far, their trace entries, the node the job is at, and the progress of a step
// that takes a while (Render's encode, Check source's read). The last frame of each job is the
// finished job, with the steps it never reached faded. The examples and what the site says about
// their files are in examples.ts.
import type { Job, WalkStep } from '@transcoda/contract';
import type { JobState, JsonValue, TraceEntry, WorkflowGraph } from '@transcoda/shared';
import type { TraceSource } from '../editor/trace/trace-overlay.ts';
import { activityLine } from '../jobs/job-text.ts';
import { fmtKbps } from '../lib/rate.ts';

export interface RecordedJob {
  title: string;
  state: JobState;
  path: WalkStep[];
  trace: TraceEntry[];
}

/** One example's run: its workflow and its jobs. */
export interface Recorded {
  graph: WorkflowGraph;
  jobs: RecordedJob[];
}

export type LogTone = 'file' | 'step' | 'good' | 'keep' | 'bad';

/** What the site says about one file. */
export interface Demo {
  /** The file as the log names it. */
  file: string;
  /** What the log says about it after its name (codec, size, tracks). */
  about: string;
  /**
   * Display values swapped into the trace: the picture height, the bitrate and the size gate's
   * saving (Save space shows its clips as full films).
   */
  shown?: { height: number; bitrateKbps: number; savedPercent?: number };
  /** A log line when the job has passed a node, by node id. */
  says?: Record<string, string>;
  /** The last log line: what happened to the file. */
  end: string;
  tone: 'good' | 'keep' | 'bad';
  /** What the file adds to the example's count (gigabytes saved, tracks removed, …). */
  counts: number;
}

/** One entry with the demo's display values in place of the clip's. */
function illustrateEntry(e: TraceEntry, shown: NonNullable<Demo['shown']>): TraceEntry {
  const reason = e.reason
    .replace(/\b\d{3,4}p\b/g, `${shown.height}p`)
    .replace(/at most [\d.]+ [kMG]b\/s/, `at most ${fmtKbps(shown.bitrateKbps)}`)
    .replace(
      /saved [\d.]+%/,
      shown.savedPercent === undefined ? '$&' : `saved ${shown.savedPercent}%`,
    );
  const findings: Record<string, JsonValue> = { ...e.findings };
  if ('height' in findings) findings.height = shown.height;
  if ('bitrateKbps' in findings) findings.bitrateKbps = shown.bitrateKbps;
  if ('savedPercent' in findings && shown.savedPercent !== undefined) {
    findings.savedPercent = shown.savedPercent;
  }
  return { ...e, reason, findings };
}

/** The job with the demo's display values, if it has any; the trace's structure is kept. */
export function illustrate(job: RecordedJob, demo: Demo): RecordedJob {
  const { shown } = demo;
  if (!shown) return job;
  return { ...job, trace: job.trace.map((e) => illustrateEntry(e, shown)) };
}

export interface LogLine {
  text: string;
  tone: LogTone;
}

export interface Frame {
  source: TraceSource;
  /** The running step's progress while it works (Render, Check source), else null. */
  progress: number | null;
  activity: string | undefined;
  /** How long the frame stays. */
  ms: number;
  /** The log so far (the last few lines). */
  log: LogLine[];
  /** The example's count so far (gigabytes saved, tracks removed, …). */
  count: number;
  /** How far through its example's run this frame ends, 0 to 1 (the tab's ring). */
  through: number;
}

/** How long each kind of step stays lit, and the pauses around a file. */
const STEP_MS: Record<string, number> = {
  'core:input-manual': 700,
  'core:video-is': 1000,
  'core:encode-video': 700,
  'core:encode-audio': 600,
  'core:keep-languages': 1100,
  'core:remove-duplicate-audio': 1000,
  'core:set-default-track': 900,
  'core:embed-sidecar-subtitles': 1200,
  'core:size-gate': 1100,
  'core:replace-original': 1000,
  'core:notify-webhook': 1000,
};
const RENDER_TYPE = 'core:render';
const CHECK_TYPE = 'core:check-source';
/** The steps that show their progress while they work. */
const PROGRESS_TYPES: ReadonlySet<string> = new Set([RENDER_TYPE, CHECK_TYPE]);
/**
 * Such a step's progress goes up in these steps, one frame each, from 0 to 100 % over about four
 * seconds; site.css eases the fill between them.
 */
const PROGRESS_STEP = 5;
const PROGRESS_TICK_MS = 200;
/** A progress step's verdict, once it is done, before the job moves on. */
const VERDICT_MS = 700;
const SETTLED_MS = 2800;
const START_MS = 1200;
const LOG_LINES = 6;

/** The running state a job is in at a node, for the activity line ("Encoding · 40%"). */
function stateAt(type: string | undefined, phase: TraceEntry['phase'] | undefined): JobState {
  if (type === RENDER_TYPE) return 'encoding';
  if (type === CHECK_TYPE) return 'verifying';
  if (type === 'core:replace-original') return 'replacing';
  if (type === 'core:size-gate') return 'verifying';
  if (phase === 'decide') return 'deciding';
  if (phase === 'build') return 'building';
  return 'probing';
}

/** activityLine reads only these; the rest of a Job does not matter to it. */
function activity(state: JobState, percent: number | null): string | undefined {
  const verify = state === 'verifying' && percent !== null;
  const live: Pick<Job, 'state' | 'paused' | 'approval' | 'progress'> = {
    state,
    paused: false,
    approval: null,
    progress:
      percent === null
        ? null
        : {
            percent,
            outTimeSeconds: 0,
            speed: null,
            fps: null,
            sizeBytes: null,
            etaSeconds: null,
            // Check source reads the whole file: "Verifying · checking the source".
            ...(verify && { verify: { stage: 'source' as const, done: null, total: null } }),
          },
  };
  return activityLine(live as Job);
}

/**
 * Every frame of one run: a still start, then each job step by step (Render and Check source
 * filling from 0 to 100 %), each ending on the finished job. The log starts empty and runs on from
 * file to file; the count starts at nothing. With `reduced`, the run is one frame: the finished
 * run, its whole log and its count (nothing moves).
 */
export function buildFrames(data: Recorded, demos: readonly Demo[], reduced = false): Frame[] {
  const frames = run(data, demos);
  const total = frames.reduce((sum, f) => sum + f.ms, 0);
  let elapsed = 0;
  const timed = frames.map((f) => {
    elapsed += f.ms;
    return { ...f, through: total === 0 ? 1 : elapsed / total };
  });
  const last = timed.at(-1);
  return reduced && last ? [{ ...last, through: 1 }] : timed;
}

function run(data: Recorded, demos: readonly Demo[]): Frame[] {
  const typeOf = new Map(data.graph.nodes.map((n) => [n.id, n.type]));
  const frames: Frame[] = [];
  let log: LogLine[] = [];
  let count = 0;
  const push = (f: Omit<Frame, 'log' | 'count' | 'through'>, line?: LogLine) => {
    if (line) log = [...log, line].slice(-LOG_LINES);
    frames.push({ ...f, log, count, through: 0 });
  };
  push({
    source: { trace: [], steps: [], jobState: 'queued', currentNode: null },
    progress: null,
    activity: undefined,
    ms: START_MS,
  });
  for (const [j, recordedJob] of data.jobs.entries()) {
    const demo = demos[j];
    if (!demo) continue;
    const job = illustrate(recordedJob, demo);
    /** The line due once the job has passed `nodeId`. */
    const says = (nodeId: string): LogLine | undefined => {
      const text = demo.says?.[nodeId];
      return text === undefined ? undefined : { text, tone: 'step' };
    };
    for (const [i, step] of job.path.entries()) {
      const reached = new Set(job.path.slice(0, i + 1).map((s) => s.nodeId));
      const type = typeOf.get(step.nodeId);
      const trace = job.trace.filter((e) => reached.has(e.nodeId));
      const own = trace.filter((e) => e.nodeId === step.nodeId);
      // A job with nothing to do ends once it is planned: its finish steps (Render, Replace
      // original) are on the walk with their planned entries, but never ran.
      if (job.state === 'nothing_to_do' && own[0]?.phase === 'finish') break;
      const state = stateAt(type, own[0]?.phase);
      const at = (entries: TraceEntry[]): TraceSource => ({
        trace: entries,
        steps: job.path.slice(0, i + 1),
        jobState: state,
        currentNode: { workflowPath: step.workflowPath, nodeId: step.nodeId },
      });
      const first =
        i === 0 ? { text: `› ${demo.file}  ${demo.about}`, tone: 'file' as const } : undefined;
      if (type !== undefined && PROGRESS_TYPES.has(type)) {
        // While it works, Render has only its planned entry and Check source none; the verdict
        // comes after.
        const working =
          type === RENDER_TYPE && own.length > 1
            ? trace.filter((e) => e !== own.at(-1))
            : trace.filter((e) => type === RENDER_TYPE || e.nodeId !== step.nodeId);
        // Nor has it left by a port yet, so none of its outputs is lit.
        const running = {
          ...at(working),
          steps: [...job.path.slice(0, i), { ...step, port: null }],
        };
        for (let p = 0; p <= 100; p += PROGRESS_STEP) {
          push({
            source: running,
            progress: p,
            activity: activity(state, p),
            ms: PROGRESS_TICK_MS,
          });
        }
        push(
          { source: at(trace), progress: null, activity: undefined, ms: VERDICT_MS },
          says(step.nodeId),
        );
        continue;
      }
      push(
        {
          source: at(trace),
          progress: null,
          activity: activity(state, null),
          ms: (type === undefined ? undefined : STEP_MS[type]) ?? 800,
        },
        first ?? says(step.nodeId),
      );
    }
    count += demo.counts;
    push(
      {
        source: { trace: job.trace, steps: job.path, jobState: job.state, currentNode: null },
        progress: null,
        activity: undefined,
        ms: SETTLED_MS,
      },
      { text: `  ${demo.end}`, tone: demo.tone },
    );
  }
  return frames;
}

/**
 * The graph as the site draws it: without an example's "Start here" note, which the headline
 * stands in for (it would only push the steps below the fold). Other notes stay.
 */
export function siteGraph(graph: WorkflowGraph): WorkflowGraph {
  return { ...graph, groups: (graph.groups ?? []).filter((g) => g.id !== 'start') };
}

/**
 * The frame the page shows still (`?still`, the screenshots): the last file at 60 % through its
 * encode, with the first file's saving counted.
 */
export function stillFrame(frames: readonly Frame[]): number {
  const at60 = frames.findLastIndex((f) => f.progress === 60);
  const i = at60 < 0 ? frames.findLastIndex((f) => f.progress !== null) : at60;
  return i < 0 ? frames.length - 1 : i;
}
