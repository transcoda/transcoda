// What the jobs screens (07, 08) say about a job: its verdict, chip word, detail line and place.
// Pure functions over the `jobs.list` row; the copy follows screen 07's rows.
import type { Job } from '@transcoda/contract';
import { JOB_STATES, type JobState, RUNNING_JOB_STATES } from '@transcoda/shared';
import { fmtBytes, fmtPercent, fmtSaving } from '../lib/bytes.ts';
import { fmtDate } from '../lib/time.ts';

export type { Job };
/** `RUNNING_JOB_STATES` is typed `readonly JobState[]` by the engine, so the union is spelled out. */
export type RunningState =
  | 'probing'
  | 'deciding'
  | 'building'
  | 'encoding'
  | 'verifying'
  | 'replacing';

export type Verdict =
  | 'running'
  | 'queued'
  | 'replaced'
  | 'kept'
  | 'noop'
  | 'skipped'
  | 'failed'
  | 'dry'
  | 'cancelled'
  | 'already'
  | 'attention'
  | 'damaged'
  | 'sidecars';

const VERDICT_OF: Record<JobState, Verdict> = {
  queued: 'queued',
  probing: 'running',
  deciding: 'running',
  building: 'running',
  encoding: 'running',
  verifying: 'running',
  replacing: 'running',
  done: 'replaced',
  kept_original: 'kept',
  nothing_to_do: 'noop',
  skipped: 'skipped',
  failed: 'failed',
  dry_run: 'dry',
  cancelled: 'cancelled',
  already_processed: 'already',
};

/**
 * A job that finished `done` but left problems behind (a required plugin finish step failed, the
 * server stopped before the remaining steps) needs attention: the file was replaced, something
 * after it was not. A kept original whose source turned out damaged is "Damaged source", not a
 * plain kept original and never a failure. A `done` job that only wrote subtitle files kept its
 * video as it is: "Subtitles written", never "Replaced".
 */
export function verdictOf(job: {
  state: JobState;
  problems?: readonly string[];
  result?: { sourceDamaged?: boolean; sidecarsOnly?: boolean | undefined } | null;
}): Verdict {
  if (job.state === 'done' && (job.problems?.length ?? 0) > 0) return 'attention';
  if (job.state === 'kept_original' && job.result?.sourceDamaged === true) return 'damaged';
  if (job.state === 'done' && job.result?.sidecarsOnly === true) return 'sidecars';
  return VERDICT_OF[job.state];
}

export const VERDICT_WORD: Record<Verdict, string> = {
  running: 'Running',
  queued: 'Queued',
  replaced: 'Replaced',
  kept: 'Kept original',
  noop: 'Nothing to do',
  skipped: 'Skipped',
  failed: 'Failed',
  dry: 'Dry run',
  cancelled: 'Canceled',
  already: 'Already processed',
  attention: 'Needs attention',
  damaged: 'Damaged source',
  sidecars: 'Subtitles written',
};

export const PHASE_WORD: Record<RunningState, string> = {
  probing: 'Probing',
  deciding: 'Deciding',
  building: 'Building',
  encoding: 'Encoding',
  verifying: 'Verifying',
  replacing: 'Replacing',
};

/** The chip word of a planned job that waits for its lane. */
const PLANNED_WORD = 'Planned';

/** The chip word of a job whose result an Approval step holds for a person. */
export const APPROVAL_WORD = 'Waiting for approval';

const isRunning = (s: JobState): s is RunningState => RUNNING_JOB_STATES.includes(s);

/**
 * A job that is planned and waits for a free lane: the engine leaves the state at `building` and
 * names the lane the job waits for (the row's `lane`); a job still building has none yet.
 */
export function isWaitingForLane(job: Pick<Job, 'state' | 'lane'>): boolean {
  return job.state === 'building' && job.lane !== null;
}

/**
 * What a dry run's verdict says: the dry run is a tag (the "Dry run" badge), the word is what
 * would have happened. Only the two outcomes that mean a change get a "would"; nothing to do,
 * failed, skipped and the rest read as they are.
 */
const WOULD_WORD: Partial<Record<Verdict, string>> = {
  dry: 'Would replace',
  kept: 'Would keep original',
  // A dry run that found the damage says the same: the check ran for real.
  damaged: 'Damaged source',
};

/**
 * A plan-only dry run whose size gate decides after encoding (#41): "Would replace if it saves ≥
 * 25%"; null for anything else.
 */
export function dependsWord(job: {
  state: JobState;
  dryRun?: boolean;
  dependsOnSize?: Job['dependsOnSize'];
}): string | null {
  if (!job.dryRun || job.state !== 'dry_run' || !job.dependsOnSize) return null;
  return `Would replace if it saves ≥ ${job.dependsOnSize.minSavingPercent}%`;
}

/** The chip word: the phase while running ("Encoding"), else the verdict (as a "would" in a dry run). */
export function stateWord(
  job: Pick<Job, 'state'> & {
    lane?: Job['lane'];
    problems?: readonly string[];
    result?: { sourceDamaged?: boolean; sidecarsOnly?: boolean | undefined } | null;
    dryRun?: boolean;
    dependsOnSize?: Job['dependsOnSize'];
    approval?: Job['approval'];
  },
): string {
  if (job.state === 'building' && job.lane) return PLANNED_WORD;
  if (job.approval) return APPROVAL_WORD;
  if (isRunning(job.state)) return PHASE_WORD[job.state];
  const depends = dependsWord(job);
  if (depends) return depends;
  const verdict = verdictOf(job);
  // A dry run that would only write subtitle files would not replace anything.
  if (job.dryRun && verdict === 'dry' && job.result?.sidecarsOnly === true) {
    return WOULD_WRITE_SUBTITLES;
  }
  return (job.dryRun && WOULD_WORD[verdict]) || VERDICT_WORD[verdict];
}

/** A dry run's word when the job would only write subtitle files and keep the video. */
export const WOULD_WRITE_SUBTITLES = 'Would write subtitles';

/**
 * The size change a dry run estimates, as the real-run percent words it ("−34%"); null when there
 * is no estimate or no original size to compare it with (never a guess).
 */
export function estimatePercent(before: number | null, estimated: number | null): string | null {
  if (before === null || estimated === null || !(before > 0)) return null;
  return fmtPercent(before, estimated);
}

/**
 * The percent a dry run's chip appends ("Would replace · −34%"); only a dry run that would write.
 * A test-encode measured its output, so it shows the measured size, never the estimate.
 */
export function estimateTag(
  job: Pick<Job, 'state' | 'dryRun' | 'estimatedBytes' | 'result'> & {
    testEncode?: boolean;
    dependsOnSize?: Job['dependsOnSize'];
    reason?: string | null;
  },
): string | null {
  if (!job.dryRun || job.state !== 'dry_run') return null;
  // The size gate decides after encoding: no estimate claims what it will decide.
  if (job.dependsOnSize) return null;
  // The size gate would write the track changes alone: the encode's size is not what a run writes.
  if (writesTrackChangesOnly(job.reason)) return null;
  // Only subtitle files would be written: the video keeps its size, nothing to estimate.
  if (job.result?.sidecarsOnly) return null;
  const after = job.testEncode ? (job.result?.afterBytes ?? null) : job.estimatedBytes;
  return estimatePercent(job.result?.beforeBytes ?? null, after);
}

/**
 * The size gate's reason (engine: `saved only ${saving.toFixed(1)}%, below ${min}%`). `min` is
 * printed as JavaScript prints a number, so a tiny one comes in exponent form ("1e-7").
 */
const GATE_REASON = /^saved only (-?[\d.]+)%, below ([\d.]+(?:e[-+]?\d+)?)%$/;

/**
 * A size gate that saved too little and wrote the track changes instead (engine: `saved only
 * 4.0%, below 20% → wrote track changes without re-encoding`; a test encode: `would write`).
 */
const TRACKS_REASON =
  /^saved only (-?[\d.]+)%, below ([\d.]+(?:e[-+]?\d+)?)% → (wrote|would write) track changes without re-encoding$/;

/** The size gate saved too little and wrote (or would write) the track changes alone. */
export function writesTrackChangesOnly(reason: string | null | undefined): boolean {
  return TRACKS_REASON.test(reason ?? '');
}

/**
 * How far the encode missed the size gate: "18.3% bigger (at least 30% smaller needed)", "only 4%
 * smaller (at least 20% needed)". The size gate step and the result card word it alike.
 */
export function gateMissWords(saved: number, min: number | string): string {
  return saved < 0
    ? `${-saved}% bigger (at least ${min}% smaller needed)`
    : `only ${saved}% smaller (at least ${min}% needed)`;
}

/**
 * The size gate's track changes in a person's words, with the file that was written first and the
 * discarded re-encode as the reason: "Track changes only: the file is 3% smaller. The re-encode
 * came out 1.9% bigger (at least 30% smaller needed), so it was discarded and the video kept as it
 * is." A test encode wrote nothing, so it says what a real run would do. The written file's sizes
 * (`before`, `after`) are optional; without them the first sentence is "Track changes only."
 * Null for any other reason.
 */
export function trackChangesText(
  reason: string | null | undefined,
  sizes: { before: number | null; after: number | null } = { before: null, after: null },
): string | null {
  const m = reason ? TRACKS_REASON.exec(reason) : null;
  if (!m?.[1] || !m[2] || !m[3]) return null;
  const miss = gateMissWords(Number(plainNumber(m[1])), plainNumber(m[2]));
  if (m[3] !== 'wrote') {
    return `The test encode came out ${miss}, so a real run would keep the video as it is and write only the track changes.`;
  }
  return `${writtenWords(sizes.before, sizes.after)} The re-encode came out ${miss}, so it was discarded and the video kept as it is.`;
}

/** "Track changes only: the file is 3% smaller." for the file a size gate wrote instead. */
function writtenWords(before: number | null, after: number | null): string {
  if (before === null || after === null || !(before > 0)) return 'Track changes only.';
  const pct = Math.round(((after - before) / before) * 100);
  const how = pct === 0 ? 'about the same size' : pct < 0 ? `${-pct}% smaller` : `${pct}% bigger`;
  return `Track changes only: the file is ${how}.`;
}

/**
 * A size gate's track changes in one line, for lists: "Track changes only · re-encode grew by 1.9%
 * (gate ≥ 30%)", or for a test encode "Would write track changes · re-encode grew by …". The
 * percent is the discarded re-encode's, so the line names it. Null for any other reason.
 */
export function trackChangesLine(reason: string | null | undefined): string | null {
  const m = reason ? TRACKS_REASON.exec(reason) : null;
  if (!m?.[1] || !m[2] || !m[3]) return null;
  const gate = reEncodeWords(m[1], m[2]);
  if (gate === null) return null;
  return `${m[3] === 'wrote' ? 'Track changes only' : 'Would write track changes'} · ${gate}`;
}

/** "re-encode grew by 1.9% (gate ≥ 30%)": the gate's words, said of the discarded re-encode. */
function reEncodeWords(saved: string, min: string): string | null {
  const words = gateWords(`saved only ${saved}%, below ${min}%`);
  return words === null ? null : `re-encode ${words}`;
}

/** "3.0" → "3", "9.6" → "9.6", "-0.0" → "0": a percent as a person reads it. */
const plainNumber = (s: string) => String(Math.abs(Number(s)) === 0 ? 0 : Number(s));

/**
 * The size gate's reason in a person's words: "saved only 3% (gate ≥ 10%)", or "grew by 2% (gate ≥
 * 10%)" when the output came out bigger (a negative saving is not a small saving). Null for any
 * other reason.
 */
function gateWords(reason: string | null | undefined): string | null {
  const m = reason ? GATE_REASON.exec(reason) : null;
  if (!m?.[1] || !m[2]) return null;
  const saving = Number(plainNumber(m[1]));
  const gate = `(gate ≥ ${plainNumber(m[2])}%)`;
  return saving < 0 ? `grew by ${-saving}% ${gate}` : `saved only ${saving}% ${gate}`;
}

/**
 * What a test-encode dry run measured: the outcome ("Would replace", "Would keep the original") and
 * what it rests on ("315 MB → 190 MB (−40%)", "saved only 3% (gate ≥ 10%)"). Null for anything else
 * (a plan-only dry run, a failed test-encode, missing sizes, a kept original the size gate did not
 * decide). The job page's result says the word alone: its size cell has the sizes.
 */
export function testEncodeOutcome(
  job: Pick<Job, 'state' | 'dryRun' | 'testEncode' | 'reason' | 'result'>,
): { word: string; detail: string } | null {
  if (!job.dryRun || !job.testEncode) return null;
  // The percent is the discarded re-encode's, not the file a real run would write: say so.
  const tracks = job.state === 'dry_run' ? TRACKS_REASON.exec(job.reason ?? '') : null;
  if (tracks?.[1] && tracks[2]) {
    const detail = reEncodeWords(tracks[1], tracks[2]);
    if (detail !== null) return { word: 'Would write track changes', detail };
  }
  if (job.state === 'dry_run' && job.result?.sidecarsOnly) {
    return { word: WOULD_WRITE_SUBTITLES, detail: 'the video is kept as it is' };
  }
  if (job.state === 'dry_run') {
    const before = job.result?.beforeBytes ?? null;
    const after = job.result?.afterBytes ?? null;
    if (before === null || after === null) return null;
    return {
      word: 'Would replace',
      detail: `${fmtBytes(before)} → ${fmtBytes(after)} (${fmtPercent(before, after)})`,
    };
  }
  if (job.state === 'kept_original') {
    const detail = gateWords(job.reason);
    if (detail === null) return null;
    return { word: 'Would keep the original', detail };
  }
  return null;
}

/**
 * A test-encode's outcome in one line, for lists with one cell for it: "Would replace · 315 MB →
 * 190 MB (−40%)" or "Would keep the original · saved only 3% (gate ≥ 10%)"; null as
 * {@link testEncodeOutcome}.
 */
export function testEncodeLine(
  job: Pick<Job, 'state' | 'dryRun' | 'testEncode' | 'reason' | 'result'>,
): string | null {
  const outcome = testEncodeOutcome(job);
  return outcome && `${outcome.word} · ${outcome.detail}`;
}

/** Engine reasons start lower case ("probe failed: …"); the screens print them as sentences. */
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The queue's reason for an already-processed file: `already <outcome> by v<N> on <ISO time>`
 * (reasons stored before 0.4.0 have no version), optionally followed by `; <more>`.
 */
const ALREADY = /^already ([a-z_]+)(?: by v(\d+))? on ([^\s;]+)(?:; (.+))?$/;

/** `[matroska,webm @ 0x90903c000] ` before an ffmpeg/ffprobe message. */
const DEMUXER_PREFIX = /^\[[^\]]* @ 0x[0-9a-f]+\]\s*/i;

/** ffprobe's own messages, said as what they mean for the file. */
const PROBE_WORDS: readonly [RegExp, string][] = [
  [/^invalid data found when processing input$/i, 'ffprobe found invalid data in the file'],
  [/^no such file or directory$/i, 'the file is no longer there'],
  [/^permission denied$/i, "Transcoda isn't allowed to read the file"],
  [/^ffprobe was not found$/i, 'ffprobe was not found on the server'],
];

/**
 * ffprobe's error as one clause: the last message in plain words, earlier ones in brackets
 * ("ffprobe found invalid data in the file (EBML header parsing failed)"). Reasons stored before
 * #44 ("probe failed: …") may carry node's "Command failed: <command line>" and the file's path;
 * both are left out here (the job log keeps the raw error).
 */
export function probeClause(detail: string): string {
  const lines = detail.split('\n').map((l) => l.trim());
  // The command line ends with the file's path, so an exact prefix can be removed even when the
  // path or the message holds ": " ("/media/Film: The Movie.mkv: Invalid data: …").
  const path = lines.find((l) => l.startsWith('Command failed:'))?.match(/ -of json (\/.+)$/)?.[1];
  const stripPath = (l: string) =>
    path !== undefined && l.startsWith(`${path}: `)
      ? l.slice(path.length + 2)
      : l.replace(/^\/.*?\.[a-z0-9]{2,4}:\s+/i, '');
  const messages = lines
    .filter((l) => l !== '' && !l.startsWith('Command failed:'))
    .map((l) => stripPath(l.replace(DEMUXER_PREFIX, '')).trim())
    .filter((l) => l !== '');
  const last = messages.at(-1);
  if (last === undefined) return 'ffprobe could not read it';
  const words = PROBE_WORDS.find(([re]) => re.test(last))?.[1] ?? last;
  // At most two earlier messages, so a long ffprobe dump stays a short reason (the log has it all).
  const extra = messages.slice(0, -1);
  const shown = extra.length > 2 ? [...extra.slice(0, 2), '…'] : extra;
  return shown.length > 0 ? `${words} (${shown.join('; ')})` : words;
}

/** A reason stored before #44: "probe failed: <ffprobe's message, maybe the whole command>". */
const LEGACY_PROBE = /^probe failed:\s*/i;

/**
 * A job's reason in words: the queue's "already nothing_to_do on 2026-10-17T04:18:10.386Z"
 * becomes "Processed on 17 Oct 2026: nothing to do", and a nothing-to-do job without a reason (jobs
 * from before the engine said "already as planned") "Already complies with every rule". An older
 * probe failure ("probe failed: Command failed: ffprobe …") reads as today's "The file couldn't be
 * read: …". Anything else is the engine's reason as it is (null when there is none); screens print
 * it with `sentence`.
 */
export function reasonOf(job: Pick<Job, 'state' | 'reason'>): string | null {
  const { state, reason } = job;
  const legacy = reason ? LEGACY_PROBE.exec(reason) : null;
  if (reason && legacy) {
    return `The file couldn't be read: ${probeClause(reason.slice(legacy[0].length))}`;
  }
  // One wording on every page: the engine's "already as planned" says the same thing.
  if (state === 'nothing_to_do' && (!reason || reason === 'already as planned')) {
    return 'Already complies with every rule';
  }
  // The engine's code for a file changed within the settle window, said as what happens next.
  if (reason === 'still growing') {
    return 'Changed in the last few minutes: it is picked up once it stops changing';
  }
  // The size gate's reason, as the test-encode results word it.
  const gate = gateWords(reason);
  if (gate !== null) return gate;
  if (state === 'already_processed' && reason) {
    const m = ALREADY.exec(reason);
    const outcome = m?.[1] as JobState | undefined;
    const by = m?.[2] ? ` by v${m[2]}` : '';
    const at = m?.[3];
    const more = m?.[4] ? `; ${m[4]}` : '';
    if (outcome && at && JOB_STATES.includes(outcome) && !Number.isNaN(Date.parse(at))) {
      // A job that only wrote subtitle files replaced nothing (prior-runs.ts words it so).
      const sidecarsOnly = m?.[4]?.startsWith('that job wrote its subtitle files') === true;
      const word = stateWord({ state: outcome, result: { sidecarsOnly } }).toLowerCase();
      return `Processed${by} on ${fmtDate(at)}: ${word}${more}`;
    }
  }
  return reason;
}

/** "40 s", "3 min", "1 h 23 min": a time left, rounded to what a person reads. */
export function fmtTimeLeft(seconds: number): string {
  // Rounded first, so 59.6 s reads as 1 min, not 60 s.
  const whole = Math.round(seconds);
  if (whole < 60) return `${Math.max(0, whole)} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** "ETA 40 s", "ETA 3 min", "ETA 1 h 23 min" */
export function fmtEta(seconds: number): string {
  return `ETA ${fmtTimeLeft(seconds)}`;
}

/** Whole percent of an encoding job, or null without one. */
export function percentOf(job: Job): number | null {
  const p = job.progress?.percent;
  return p === null || p === undefined ? null : Math.min(100, Math.max(0, Math.round(p)));
}

/** fps and ETA of an encoding job ("118 fps", "ETA 3 min"); either is left out when unknown. */
function speedParts(job: Job): string[] {
  const parts: string[] = [];
  const fps = job.progress?.fps;
  const eta = job.progress?.etaSeconds;
  if (fps !== null && fps !== undefined) parts.push(`${Math.round(fps)} fps`);
  if (eta !== null && eta !== undefined) parts.push(fmtEta(eta));
  return parts;
}

/** An encoding job's pass before the encode: reading an audio track for its loudness. */
const MEASURING_LOUDNESS = 'Measuring loudness';
/** A Quality gate scoring the result against the source. */
const MEASURING_QUALITY = 'Measuring picture quality (VMAF)';

const RUNNING_DETAIL: Record<Exclude<RunningState, 'encoding'>, string> = {
  probing: 'Reading the file',
  deciding: 'Deciding',
  building: 'Building the plan',
  verifying: 'Checking duration, streams and decode',
  replacing: 'Replacing the original',
};

/** A verifying job's detail: its checks counted, the whole-file decode measured, or words only. */
function verifyDetail(job: Job): string {
  const v = job.progress?.verify;
  if (v?.stage === 'checks' && v.done !== null && v.total !== null) {
    return `${RUNNING_DETAIL.verifying} · ${v.done} of ${v.total} done`;
  }
  if (v?.stage === 'full-decode') {
    const pct = percentOf(job);
    return [
      'Decoding the whole file',
      ...(pct === null ? [] : [`${pct}%`]),
      ...speedParts(job),
    ].join(' · ');
  }
  if (v?.stage === 'source') return 'Decoding the same spots of the source';
  if (v?.stage === 'quality') {
    const pct = percentOf(job);
    return [MEASURING_QUALITY, ...(pct === null ? [] : [`${pct}%`])].join(' · ');
  }
  return RUNNING_DETAIL.verifying;
}

/**
 * A waiting result's line: its sizes, and when it is rejected without an answer. Only subtitle
 * files waiting say so: the video is kept, so there is no size change to show.
 */
export function approvalDetail(a: NonNullable<Job['approval']>): string {
  const sizes = a.sidecarsOnly
    ? `Subtitle files (${fmtBytes(a.afterBytes)}) · the video is kept as it is`
    : `${fmtBytes(a.beforeBytes)} → ${fmtBytes(a.afterBytes)}, ${fmtSaving(a.beforeBytes, a.afterBytes)}`;
  return `${sizes} · rejected on ${fmtDate(a.expiresAt)} without an answer`;
}

/**
 * What a running job's node and header say ("Encoding · 42%", "Verifying · 3 of 14 checks"):
 * the phase word and its measure, if any; "Paused" while paused; undefined for a job not running.
 * Verify checks are counted, not given as a percent (each check is a different amount of work).
 */
export function activityLine(job: Job): string | undefined {
  if (job.paused) return 'Paused';
  if (!isRunning(job.state)) return undefined;
  if (job.approval) return APPROVAL_WORD;
  const word = PHASE_WORD[job.state];
  const pct = percentOf(job);
  const v = job.progress?.verify;
  if (job.state === 'verifying' && v) {
    if (v.stage === 'checks' && v.done !== null && v.total !== null) {
      return `${word} · ${v.done} of ${v.total} checks`;
    }
    if (v.stage === 'full-decode') return `${word} · whole file${pct === null ? '' : ` ${pct}%`}`;
    if (v.stage === 'quality') return `${word} · VMAF${pct === null ? '' : ` ${pct}%`}`;
    return `${word} · checking the source`;
  }
  if (job.state === 'encoding' && job.progress?.measure === 'loudness') {
    return `${word} · measuring loudness${pct === null ? '' : ` ${pct}%`}`;
  }
  return pct === null ? word : `${word} · ${pct}%`;
}

/**
 * A queued job held until its result has room to wait for approval (the server's limit for
 * results waiting for approval): it runs again on its own once some are approved, rejected or
 * expire.
 */
function approvalRoomWait(room: NonNullable<Job['heldForApprovalRoom']>): string {
  return `${APPROVAL_ROOM_WAIT} · about ${fmtBytes(room.needBytes)} needed`;
}

/** The start of the line for a job held for room to wait for approval. */
const APPROVAL_ROOM_WAIT = 'Waiting for room to hold its result for approval';

/**
 * When a job its library's run hours hold back can start: "starts at 22:00" today, "starts Sat
 * 09:00" on a later day (the server's wall clock), or that no hours are chosen.
 */
export function runHoursWait(hold: NonNullable<Job['heldByRunHours']>, now: Date): string {
  if (hold.opensAt === null) return 'none are chosen for this library';
  const opens = new Date(hold.opensAt);
  const day = (d: Date) =>
    d.toLocaleDateString('en-GB', { timeZone: hold.timeZone, weekday: 'short', day: 'numeric' });
  const time = opens.toLocaleTimeString('en-GB', {
    timeZone: hold.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const weekday = opens.toLocaleDateString('en-GB', { timeZone: hold.timeZone, weekday: 'short' });
  return day(opens) === day(now) ? `starts at ${time}` : `starts ${weekday} ${time}`;
}

/**
 * Why a queued job does not start, in the Jobs list's words: "Paused" (the job itself), "Queue
 * paused" (the whole queue); null when it is not queued or simply waits its turn. The run page says
 * the same.
 */
export function queuedWait(
  job: { state: JobState; paused: boolean },
  queuePaused: boolean,
): string | null {
  if (job.state !== 'queued') return null;
  if (job.paused) return 'Paused';
  return queuePaused ? 'Queue paused' : null;
}

/**
 * The line under the progress bar (screen 07's detail column). `queuePaused`: the whole queue is
 * paused, so a queued job is not waiting for a lane but for the queue. A job its library's run
 * hours hold back says when it can start (`now` for tests); one held for room to wait for approval
 * says how much it needs.
 */
export function detailLine(job: Job, opts: { queuePaused?: boolean; now?: Date } = {}): string {
  const hold = job.heldByRunHours;
  const held = hold
    ? `waiting for run hours · ${runHoursWait(hold, opts.now ?? new Date())}`
    : null;
  switch (job.state) {
    case 'encoding': {
      const pct = percentOf(job);
      if (job.progress?.measure === 'loudness') {
        return [MEASURING_LOUDNESS, ...(pct === null ? [] : [`${pct}%`]), ...speedParts(job)].join(
          ' · ',
        );
      }
      if (pct === null) return 'Encoding';
      return [`${pct}%`, ...speedParts(job)].join(' · ');
    }
    case 'building':
      if (held && isWaitingForLane(job)) return `Planned · ${held}`;
      return isWaitingForLane(job)
        ? `Planned · waiting for ${job.lane === 'encode' ? 'the encoder' : 'quick tasks'}`
        : RUNNING_DETAIL.building;
    case 'replacing':
      // C4: the replace waits for free space ("waiting for 5.40 GB free on /media (5.10 GB free)").
      return job.reason ? sentence(job.reason) : RUNNING_DETAIL.replacing;
    case 'verifying':
      return job.approval ? approvalDetail(job.approval) : verifyDetail(job);
    case 'probing':
    case 'deciding':
      return RUNNING_DETAIL[job.state];
    case 'queued': {
      const room = job.heldForApprovalRoom;
      return (
        queuedWait(job, opts.queuePaused ?? false) ??
        (room ? approvalRoomWait(room) : held ? sentence(held) : 'Waiting its turn')
      );
    }
    case 'done': {
      const first = job.problems[0];
      if (first !== undefined) return `done · needs attention: ${first}`;
      const r = job.result;
      // Only subtitle files were written: the engine's reason says which, and that the video stayed.
      if (r?.sidecarsOnly) return job.reason ? sentence(job.reason) : 'Video kept as it is';
      if (!r || r.beforeBytes === null || r.afterBytes === null) return 'Replaced';
      // A size gate that saved too little wrote the track changes alone: say so first.
      const tracks = writesTrackChangesOnly(job.reason) ? 'Track changes only · ' : '';
      const sizes = `${tracks}${fmtBytes(r.beforeBytes)} → ${fmtBytes(r.afterBytes)}, ${fmtSaving(r.beforeBytes, r.afterBytes)}`;
      // The chip already says "Replaced"; only the recycle folder is worth a word (the original
      // is not gone), never "original replaced". A restore put the original back.
      if (r.restored) return `${sizes} · original restored`;
      return r.replacedTo === 'recycle' ? `${sizes} · original in recycle folder` : sizes;
    }
    case 'kept_original': {
      // The "Kept original" chip says the file is untouched; the line only adds why.
      const reason = reasonOf(job);
      return reason ? sentence(reason) : '';
    }
    case 'failed': {
      const reason = reasonOf(job);
      return reason ? `${sentence(reason)} · original untouched` : 'Original untouched';
    }
    case 'skipped': {
      // reasonOf words the engine's codes ("still growing") as the run page does.
      const reason = reasonOf(job);
      return reason ? sentence(reason) : 'Skipped';
    }
    case 'nothing_to_do':
      // reasonOf words it as the run page does ("Already complies with every rule").
      return sentence(reasonOf(job) ?? '');
    case 'dry_run':
      // A test-encode measured its output: it says what it found, not that a plan is ready.
      if (job.testEncode) return testEncodeLine(job) ?? WOULD_WORD.dry ?? 'Would replace';
      // The plan itself, worded as on the run page ("Convert 1 video track").
      return job.planSummary || job.reason
        ? sentence(job.planSummary ?? job.reason ?? '')
        : 'Plan ready';
    case 'cancelled':
      return 'Canceled · original untouched';
    case 'already_processed': {
      const reason = reasonOf(job);
      return reason ? sentence(reason) : 'Already processed';
    }
  }
}

/** The running card's line on a phone (screen 08): "Encoding · 118 fps · ETA 3 min". */
export function phoneRunningLine(job: Job): string {
  if (job.state === 'encoding') {
    const word = job.progress?.measure === 'loudness' ? MEASURING_LOUDNESS : 'Encoding';
    return [word, ...speedParts(job)].join(' · ');
  }
  return detailLine(job);
}

/**
 * A write step's reason as a dry run words it: "replace the original (…)" → "would replace the
 * original (…)"; a dry run never changed anything, so it never reads as done. Other reasons and
 * ones that already say "would" are left as they are.
 */
export function wouldText(reason: string): string {
  return /^(replace|move|copy) /.test(reason) ? `would ${reason}` : reason;
}

/**
 * A write step's reason on the canvas when the only change is writing subtitle files
 * (`plan.sidecarsOnly`), in a plan's, a dry run's or a finished run's words: the video is kept as
 * it is. Null for any other reason.
 */
export function sidecarsOnlyText(reason: string, tense: 'plan' | 'would' | 'did'): string | null {
  const verb = (base: string, past: string) =>
    tense === 'did' ? past : tense === 'would' ? `would ${base}` : base;
  if (/^replace the original\b/.test(reason)) {
    return `${verb('write', 'wrote')} the subtitle files next to the video; the video is kept as it is`;
  }
  // A move takes the job's output; with none, the original is copied and stays where it is.
  const m = /^(?:move|copy) the result to (.+)$/.exec(reason);
  if (!m?.[1]) return null;
  return `${verb('copy', 'copied')} the video as it is to ${m[1]}, with its subtitle files`;
}

/** What a dry run its size gate decides says on its Replace original step (#41). */
export const REPLACE_IF_GATE_PASSES =
  'would replace the original if the size gate passes; otherwise keeps it';

/**
 * {@link wouldText} for a dry run whose size gate decides after encoding: the write steps are
 * conditional ("would replace the original if the size gate passes; otherwise keeps it", "would
 * move the result to /out if the size gate passes; otherwise keeps it").
 */
export function dependsOnSizeText(reason: string): string {
  if (/^replace the original\b/.test(reason)) return REPLACE_IF_GATE_PASSES;
  if (/^(move|copy) /.test(reason)) {
    return `would ${reason} if the size gate passes; otherwise keeps it`;
  }
  return wouldText(reason);
}

/** The first clause of a reason, lower case ("Only 6% smaller, size gate …" → "only 6% smaller"). */
function shortReason(reason: string | null): string | null {
  if (!reason) return null;
  const first = reason.split(/[,;]/)[0]?.trim() ?? '';
  return first ? first.charAt(0).toLowerCase() + first.slice(1) : null;
}

/** A finished row on a phone (screen 08): `${VERDICT_WORD} · ${short reason}`. */
export function phoneLine(job: Job): string {
  const verdict = verdictOf(job);
  const word = stateWord(job);
  let short: string | null = null;
  switch (verdict) {
    case 'replaced': {
      const r = job.result;
      short =
        r && r.beforeBytes !== null && r.afterBytes !== null
          ? fmtSaving(r.beforeBytes, r.afterBytes)
          : null;
      // A size gate that saved too little wrote the track changes alone: the saving is theirs.
      if (writesTrackChangesOnly(job.reason)) {
        short = short ? `track changes only, ${short}` : 'track changes only';
      }
      break;
    }
    case 'failed':
    case 'cancelled':
      short = 'original untouched';
      break;
    case 'attention':
      short = shortReason(job.problems[0] ?? null);
      break;
    case 'noop':
      short = null;
      break;
    default:
      short = shortReason(reasonOf(job));
  }
  const line = short ? `${word} · ${short}` : word;
  // A dry run is a tag, not an outcome: it says so up front, then what would have happened.
  return job.dryRun ? `Dry run · ${line}` : line;
}

/** "v7" */
export function versionText(job: Job): string {
  return `v${job.workflowVersion}`;
}

/** What a queued real job's version means; it can change before the job starts. */
export const QUEUED_VERSION_NOTE = 'runs on the version active when it starts';

/**
 * The filter chips in order. `states: []` is "All" (no state filter); "Paused" is the paused flag
 * over the active states (client-side: the API filters by state only).
 */
export const FILTERS: ReadonlyArray<{
  label: string;
  states: JobState[];
  paused?: true;
  /** Only jobs with problems (a `done` job whose finish steps went wrong). */
  problems?: true;
  /** Only plan-only dry runs whose size gate decides after encoding (#41). */
  dependsOnSize?: true;
  /** Only jobs whose result an Approval step holds for a person. */
  awaitingApproval?: true;
}> = [
  { label: 'All', states: [] },
  { label: 'Running', states: [...RUNNING_JOB_STATES] },
  { label: 'Queued', states: ['queued'] },
  { label: 'Replaced', states: ['done'] },
  { label: 'Kept original', states: ['kept_original'] },
  { label: 'Nothing to do', states: ['nothing_to_do'] },
  { label: 'Skipped', states: ['skipped'] },
  { label: 'Failed', states: ['failed'] },
  // A dry run is a tag on every outcome; this chip is the outcome only a dry run has, worded as
  // every page words it (a dry run that would do nothing counts under Nothing to do).
  { label: 'Would replace', states: ['dry_run'] },
  { label: 'Depends on size', states: ['dry_run'], dependsOnSize: true },
  { label: APPROVAL_WORD, states: [], awaitingApproval: true },
  { label: 'Canceled', states: ['cancelled'] },
  { label: 'Needs attention', states: [], problems: true },
  { label: 'Paused', states: ['queued', ...RUNNING_JOB_STATES], paused: true },
];
