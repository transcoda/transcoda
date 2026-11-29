// The measure pass of two-pass loudness normalization: before the encode, each normalized audio
// track is read once through loudnorm, and the argv is rendered again with what it measured. The
// rules are in docs/dev/engine.md, "Loudness normalization".
import { join } from 'node:path';
import type { StreamPlan } from '@transcoda/sdk';
import type { JobRow } from '../../db/repos/jobs/jobs.ts';
import { parseLoudnorm } from '../encode/loudness.ts';
import { toJobProgress } from '../encode/progress.ts';
import {
  ffmpegFailure,
  kept,
  type LoudnessMeasured,
  loudnessKey,
  loudnessMeasureArgs,
  loudnessStreams,
  RenderError,
  renderArgs,
  renderCommandLine,
} from '../model/model.ts';
import type { JobControl } from '../queue/scheduler.ts';
import type { PipelineCore } from './core.ts';
import {
  type End,
  fail,
  final,
  message,
  PASS_LOG_ARGS,
  PROGRESS_INTERVAL_MS,
  type Prepared,
  renderInputOf,
  retryable,
} from './types.ts';

/** stderr lines kept from a measure pass: loudnorm's JSON block and what ffmpeg says after it. */
const KEPT_LINES = 64;

/** One stream per measurement the plan needs (streams that share a `loudnessKey` share it). */
function toMeasure(p: Prepared): StreamPlan[] {
  const seen = new Set<string>();
  return loudnessStreams(kept(p.model)).filter((s) => {
    const key = loudnessKey(s);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Runs one measure pass; its measurement, `silent`, or how the job ends. */
async function measureOne(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  s: StreamPlan,
): Promise<LoudnessMeasured | 'silent' | End> {
  const { config } = core.deps;
  const what = `measuring the loudness of audio #${s.sourceIndex}`;
  const lines: string[] = [];
  let lastWrite = Number.NEGATIVE_INFINITY;
  const proc = core.deps.spawner.spawn(config.ffmpegPath, loudnessMeasureArgs(p.realPath, s), {
    logPath: p.logPath,
    pidFile: join(p.tempDir, 'ffmpeg.pid'),
    log: core.deps.log,
    onProgress: (sample) => {
      if (ctl.signal.aborted) return;
      const t = core.deps.now().getTime();
      if (t - lastWrite < PROGRESS_INTERVAL_MS) return;
      lastWrite = t;
      const progress = toJobProgress(sample, p.probe.durationSeconds);
      // Audio only: ffmpeg's fps counts no frames here.
      core.update(job, ctl, { progress: { ...progress, fps: null, measure: 'loudness' } });
    },
    onStderrLine: (line) => {
      lines.push(line);
      if (lines.length > KEPT_LINES) lines.shift();
    },
  });
  ctl.attach(proc);
  let result: Awaited<typeof proc.done>;
  try {
    result = await proc.done;
  } catch (err) {
    ctl.attach(null);
    core.stopIfAborted(ctl);
    return fail(retryable('encode', `${what}: ffmpeg could not start: ${message(err)}`));
  }
  ctl.attach(null);
  core.stopIfAborted(ctl);
  if (result.code !== 0) {
    const why =
      result.code === null
        ? `ffmpeg killed by ${result.signal ?? 'a signal'}`
        : `ffmpeg exited ${result.code}`;
    const cause = ffmpegFailure(lines.join('\n'));
    return fail(retryable('encode', `${what} failed: ${cause ? `${why}: ${cause}` : why}`));
  }
  const measured = parseLoudnorm(lines);
  if (measured === null) return fail(retryable('encode', `${what}: loudnorm printed no result`));
  return measured;
}

/**
 * Measures every normalized audio track of the plan (`StreamPlan.loudness`), one pass each, with
 * the job's progress marked `measure: 'loudness'`, then renders the argv again with the results.
 * A track too quiet to measure (silence) is normalized in one pass, with a warning. Null when the
 * encode may go on; a plan without normalized tracks changes nothing. Throws Stop on a cancel or
 * shutdown.
 */
export async function measureLoudness(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
): Promise<End | null> {
  const streams = toMeasure(p);
  if (streams.length === 0) return null;
  const measured = new Map<string, LoudnessMeasured | null>();
  for (const s of streams) {
    const m = await measureOne(core, job, ctl, p, s);
    if (typeof m === 'object' && 'kind' in m) return m;
    if (m === 'silent') {
      core.renderWarn(
        job,
        p,
        `audio #${s.sourceIndex} is too quiet to measure its loudness; normalized in one pass`,
      );
    }
    measured.set(loudnessKey(s), m === 'silent' ? null : m);
  }
  p.loudness = measured;
  // Rendered again on the device the argv had: the slot's GPU, else the Encoding device setting.
  const device = p.slot?.device ?? core.renderDevice().device;
  try {
    p.args = [
      ...PASS_LOG_ARGS,
      ...renderArgs({ ...renderInputOf(p), ...(device ? { device } : {}) }),
    ];
  } catch (err) {
    if (!(err instanceof RenderError)) throw err;
    return fail(final('encode', `render: ${err.message}`));
  }
  p.command = renderCommandLine(core.deps.config.ffmpegPath, p.args);
  core.update(job, ctl, { progress: null });
  return null;
}
