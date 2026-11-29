// The run the website plays: three real Save space jobs (replay.json, recorded by
// scripts/site-replay/record.ts) turned into frames for TraceCanvas, one walk step at a time, the
// way the job page sees a running job: the steps so far, their trace entries, the node the job is
// at, and the encode's progress on Render. The last frame of each job is the finished job, with the
// steps it never reached faded.
//
// The sizes are illustrative. The recorded clips are a few seconds of test picture; the site shows
// them as full films and an episode. `illustrate` swaps only display values (the picture height,
// the bitrate, the size gate's percentage) and keeps the trace's structure as the engine wrote it.
import type { Job, WalkStep } from '@transcoda/contract';
import type { JobState, JsonValue, TraceEntry, WorkflowGraph } from '@transcoda/shared';
import type { TraceSource } from '../editor/trace/trace-overlay.ts';
import { activityLine } from '../jobs/job-text.ts';
import { fmtKbps } from '../lib/rate.ts';
import recorded from './replay.json';

export interface RecordedJob {
  title: string;
  state: JobState;
  path: WalkStep[];
  trace: TraceEntry[];
}

export interface Recorded {
  graph: WorkflowGraph;
  jobs: RecordedJob[];
}

/** What the site says about each file, in the order the jobs were recorded. */
export interface Demo {
  /** The file as the log names it. */
  file: string;
  /** Codec, picture and size, as the log's first line for the file says. */
  meta: string;
  height: number;
  bitrateKbps: number;
  /** The size gate's saving, when the file reaches it. */
  savedPercent?: number;
  /** Render's line in the log, when the file is encoded. */
  rendered?: string;
  /** The last log line: what happened to the file. */
  end: string;
  tone: 'good' | 'keep';
  /** Gigabytes the file saved. */
  savedGb: number;
}

export const DEMO: readonly Demo[] = [
  {
    file: 'Night of the Living Dead (1968).mkv',
    meta: 'H.264 · 2160p · 21.4 GB',
    height: 2160,
    bitrateKbps: 29_700,
    savedPercent: 58,
    rendered: 'encoded and verified · 8.9 GB',
    end: 'replaced · 58 % smaller · original in recycle folder',
    tone: 'good',
    savedGb: 12.5,
  },
  {
    file: 'Flash Gordon (1954) S01E01.mkv',
    meta: 'HEVC · 1080p · 2.1 GB',
    height: 1080,
    bitrateKbps: 10_800,
    end: 'already HEVC · left alone',
    tone: 'keep',
    savedGb: 0,
  },
  {
    file: 'His Girl Friday (1940).mkv',
    meta: 'H.264 · 1080p · 3.2 GB',
    height: 1080,
    bitrateKbps: 4_600,
    savedPercent: 8,
    rendered: 'encoded and verified · 2.95 GB',
    end: 'only 8 % smaller · original kept',
    tone: 'keep',
    savedGb: 0,
  },
];

/** One entry with the demo's display values in place of the clip's. */
function illustrateEntry(e: TraceEntry, demo: Demo): TraceEntry {
  const reason = e.reason
    .replace(/\b\d{3,4}p\b/g, `${demo.height}p`)
    .replace(/at most [\d.]+ [kMG]b\/s/, `at most ${fmtKbps(demo.bitrateKbps)}`)
    .replace(
      /saved [\d.]+%/,
      demo.savedPercent === undefined ? '$&' : `saved ${demo.savedPercent}%`,
    );
  const findings: Record<string, JsonValue> = { ...e.findings };
  if ('height' in findings) findings.height = demo.height;
  if ('bitrateKbps' in findings) findings.bitrateKbps = demo.bitrateKbps;
  if ('savedPercent' in findings && demo.savedPercent !== undefined) {
    findings.savedPercent = demo.savedPercent;
  }
  return { ...e, reason, findings };
}

export function illustrate(job: RecordedJob, demo: Demo): RecordedJob {
  return { ...job, trace: job.trace.map((e) => illustrateEntry(e, demo)) };
}

export interface LogLine {
  text: string;
  tone: 'file' | 'step' | 'good' | 'keep';
}

export interface Frame {
  source: TraceSource;
  /** Render's progress while it encodes, else null. */
  progress: number | null;
  activity: string | undefined;
  /** How long the frame stays. */
  ms: number;
  /** The log so far (the last few lines). */
  log: LogLine[];
  /** Gigabytes saved so far in this loop. */
  savedGb: number;
}

/** How long each kind of step stays lit, and the pauses around a file. */
const STEP_MS: Record<string, number> = {
  'core:input-manual': 700,
  'core:video-is': 1000,
  'core:encode-video': 700,
  'core:encode-audio': 600,
  'core:size-gate': 1100,
  'core:replace-original': 1000,
};
const RENDER_TYPE = 'core:render';
/** Render's progress goes up in these steps. */
const RENDER_TICKS = 10;
const RENDER_TICK_MS = 320;
const SETTLED_MS = 2800;
const START_MS = 1200;
const LOG_LINES = 6;

/** The running state a job is in at a node, for the activity line ("Encoding · 40%"). */
function stateAt(type: string | undefined, phase: TraceEntry['phase'] | undefined): JobState {
  if (type === RENDER_TYPE) return 'encoding';
  if (type === 'core:replace-original') return 'replacing';
  if (type === 'core:size-gate') return 'verifying';
  if (phase === 'decide') return 'deciding';
  if (phase === 'build') return 'building';
  return 'probing';
}

/** activityLine reads only these; the rest of a Job does not matter to it. */
function activity(state: JobState, percent: number | null): string | undefined {
  const live: Pick<Job, 'state' | 'paused' | 'approval' | 'progress'> = {
    state,
    paused: false,
    approval: null,
    progress:
      percent === null
        ? null
        : { percent, outTimeSeconds: 0, speed: null, fps: null, sizeBytes: null, etaSeconds: null },
  };
  return activityLine(live as Job);
}

const pad = (word: string) => word.toLowerCase().padEnd(11);

/**
 * Every frame of one loop: a still start, then each job step by step (Render in ticks), each
 * ending on the finished job. With `reduced`, Render is one frame (no filling).
 */
export function buildFrames(
  data: Recorded,
  demos: readonly Demo[] = DEMO,
  reduced = false,
): Frame[] {
  const typeOf = new Map(data.graph.nodes.map((n) => [n.id, n.type]));
  const frames: Frame[] = [];
  let log: LogLine[] = [];
  let savedGb = 0;
  const push = (f: Omit<Frame, 'log' | 'savedGb'>, line?: LogLine) => {
    if (line) log = [...log, line].slice(-LOG_LINES);
    frames.push({ ...f, log, savedGb });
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
    log = [];
    for (const [i, step] of job.path.entries()) {
      const reached = new Set(job.path.slice(0, i + 1).map((s) => s.nodeId));
      const type = typeOf.get(step.nodeId);
      const trace = job.trace.filter((e) => reached.has(e.nodeId));
      const own = trace.filter((e) => e.nodeId === step.nodeId);
      const state = stateAt(type, own[0]?.phase);
      const at = (entries: TraceEntry[]): TraceSource => ({
        trace: entries,
        steps: job.path.slice(0, i + 1),
        jobState: state,
        currentNode: { workflowPath: step.workflowPath, nodeId: step.nodeId },
      });
      const first =
        i === 0 ? { text: `› ${demo.file}  ${demo.meta}`, tone: 'file' as const } : undefined;
      if (type === RENDER_TYPE) {
        // While it encodes, Render has only its planned entry; the verdict comes after.
        const last = own.at(-1);
        const encoding = own.length > 1 ? trace.filter((e) => e !== last) : trace;
        const ticks = reduced ? [50] : Array.from({ length: RENDER_TICKS + 1 }, (_, k) => k * 10);
        for (const p of ticks) {
          push({
            source: at(encoding),
            progress: p,
            activity: activity(state, p),
            ms: reduced ? 1600 : RENDER_TICK_MS,
          });
        }
        continue;
      }
      const line =
        type === 'core:size-gate' && demo.rendered
          ? { text: `  ${pad('render')}${demo.rendered}`, tone: 'step' as const }
          : first;
      push(
        {
          source: at(trace),
          progress: null,
          activity: activity(state, null),
          ms: (type === undefined ? undefined : STEP_MS[type]) ?? 800,
        },
        line,
      );
    }
    savedGb += demo.savedGb;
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

export const REPLAY = recorded as unknown as Recorded;

/**
 * The graph as the site draws it: without the example's "Start here" note, which the headline
 * stands in for (it would only push the steps below the fold). The other note stays.
 */
export const SITE_GRAPH: WorkflowGraph = {
  ...REPLAY.graph,
  groups: (REPLAY.graph.groups ?? []).filter((g) => g.id !== 'start'),
};

/**
 * The frame the page shows still (`?still`, the screenshots): the last file at 60 % through its
 * encode (with reduced motion, its one encoding frame), with the first file's saving counted.
 */
export function stillFrame(frames: readonly Frame[]): number {
  const at60 = frames.findLastIndex((f) => f.progress === 60);
  const i = at60 < 0 ? frames.findLastIndex((f) => f.progress !== null) : at60;
  return i < 0 ? frames.length - 1 : i;
}
