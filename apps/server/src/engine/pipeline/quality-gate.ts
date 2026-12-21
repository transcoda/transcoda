// The Quality gate in the finish steps: scores the rendered result against its source with VMAF
// (docs/dev/engine.md, "Quality gate"). The scoring ffmpeg is TRANSCODA_VMAF_FFMPEG_PATH, never the
// encoder; the score is taken at the result's picture size, or for a result larger than its
// source by round trip at the source's (encode/vmaf.ts).
import { isPicture } from '@transcoda/shared';
import { defaultExec } from '../../capabilities/ffmpeg.ts';
import type { JobRow } from '../../db/repos/jobs/jobs.ts';
import { QUALITY_GATE_SAMPLES, type QualityGateAction } from '../../nodes/core/quality-gate.ts';
import { sampleSegments, scoreVmaf, type VmafScore } from '../encode/vmaf.ts';
import { probeFile } from '../media/probe.ts';
import { filteredSize, type Size, shownSize } from '../model/model.ts';
import type { JobControl } from '../queue/scheduler.ts';
import type { GateBranch } from '../walk/walk.ts';
import type { PipelineCore } from './core.ts';
import { traceQualityGate } from './trace.ts';
import { message, type Prepared } from './types.ts';

/** What a Quality gate found. */
export type QualityMeasure =
  /** Scored: the score and how long scoring took (seconds). */
  | { kind: 'scored'; vmaf: VmafScore; seconds: number }
  /** Nothing was encoded that could look worse (the video copied, only subtitle files written). */
  | { kind: 'nothing'; why: string }
  /** The score could not be taken: the job fails, the original untouched. */
  | { kind: 'failed'; why: string };

/**
 * The result's main video stream as the plan has it (from the source, not a picture), or why
 * there is nothing to score: no video, or the video is copied and so looks as it did.
 */
export function scoredStream(
  p: Pick<Prepared, 'model' | 'sidecarsOnly' | 'trackChanges'>,
): { sourceIndex: number; filters: Prepared['model']['streams'][number]['videoFilters'] } | string {
  if (p.sidecarsOnly) return 'the video is not encoded, only subtitle files are written';
  if (p.trackChanges !== null) return 'only the track changes are written, the video is kept';
  const video = p.model.streams.find(
    (s) => s.keep && s.type === 'video' && !s.attachedPic && (s.input ?? 0) === 0,
  );
  if (video === undefined) return 'the result has no video';
  if (video.mode === 'copy') return 'the video is copied as it is, not encoded';
  return { sourceIndex: video.sourceIndex, filters: video.videoFilters };
}

/**
 * The size an upscale is scored at by round trip: the source's picture after the plan's filters
 * before the scale (a crop), when the result is larger than it; null otherwise (scored directly).
 * Sizes are as shown, and an unknown source size scores directly.
 */
export function roundtripSize(
  p: Pick<Prepared, 'probe'>,
  target: { sourceIndex: number; filters: Prepared['model']['streams'][number]['videoFilters'] },
  result: Size,
): Size | null {
  const src = p.probe.streams.find((s) => s.index === target.sourceIndex);
  const before = filteredSize(
    target.filters ? { ...target.filters, scale: undefined } : undefined,
    src ? shownSize(src) : null,
  );
  if (before === null) return null;
  return result.width * result.height > before.width * before.height ? before : null;
}

/** VMAF as people read it: one decimal. */
export const vmafText = (n: number): string => (Math.round(n * 10) / 10).toFixed(1);

/**
 * Scores the result at `p.outputPath` against the source for a Quality gate: the result is probed
 * for its video stream and picture size, then the scoring ffmpeg runs (sampled segments, or every
 * frame), reporting progress as a verify stage. Never throws but for a stop.
 */
export async function measureQuality(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  action: QualityGateAction,
): Promise<QualityMeasure> {
  const target = scoredStream(p);
  if (typeof target === 'string') return { kind: 'nothing', why: target };
  const { config } = core.deps;
  const vmaf = core.deps.capabilities().vmaf;
  if (vmaf?.available !== true) {
    const why = vmaf?.available === false ? vmaf.error : 'not probed';
    return { kind: 'failed', why: `VMAF scoring is not available (${why})` };
  }
  const exec = core.deps.exec;
  let out: Awaited<ReturnType<typeof probeFile>>;
  try {
    out = await probeFile(p.outputPath, {
      ffprobePath: config.ffprobePath,
      signal: ctl.signal,
      ...(exec ? { exec } : {}),
    });
  } catch (err) {
    core.stopIfAborted(ctl);
    return { kind: 'failed', why: `could not read the result: ${message(err)}` };
  }
  const stream = out.streams.find((s) => s.type === 'video' && !isPicture(s, out.streams));
  const size = stream ? shownSize(stream) : null;
  if (!stream || size === null) {
    return { kind: 'failed', why: 'the result has no video stream with a known size' };
  }
  const duration = out.durationSeconds > 0 ? out.durationSeconds : p.probe.durationSeconds;
  const roundtrip = roundtripSize(p, target, size);
  const segments =
    action.measure === 'full'
      ? ('full' as const)
      : sampleSegments(duration, QUALITY_GATE_SAMPLES.count, QUALITY_GATE_SAMPLES.seconds);
  const started = core.deps.now().getTime();
  let last = 0;
  try {
    const score = await scoreVmaf(
      {
        reference: p.realPath,
        referenceStream: target.sourceIndex,
        distorted: p.outputPath,
        distortedStream: stream.index,
        size,
        ...(target.filters ? { filters: target.filters } : {}),
        ...(roundtrip ? { roundtrip } : {}),
        segments,
        durationSeconds: duration > 0 ? duration : null,
      },
      {
        ffmpegPath: vmaf.path,
        signal: ctl.signal,
        exec: exec ?? defaultExec,
        onProgress: (fraction) => {
          const now = core.deps.now().getTime();
          if (fraction < 1 && now - last < 1000) return;
          last = now;
          core.update(job, ctl, {
            progress: {
              percent: Math.round(fraction * 1000) / 10,
              outTimeSeconds: 0,
              speed: null,
              fps: null,
              sizeBytes: null,
              etaSeconds: null,
              verify: { stage: 'quality', done: null, total: null },
            },
          });
        },
      },
    );
    return {
      kind: 'scored',
      vmaf: score,
      seconds: Math.round((core.deps.now().getTime() - started) / 100) / 10,
    };
  } catch (err) {
    core.stopIfAborted(ctl);
    return { kind: 'failed', why: message(err) };
  } finally {
    if (!ctl.signal.aborted) core.update(job, ctl, { progress: null });
  }
}

/** What a Quality gate decided: go on, take No (the original is kept), or fail the job. */
export type QualityDecision =
  { kind: 'pass' } | { kind: 'else'; why: string } | { kind: 'fail'; why: string; retry: boolean };

/**
 * Runs a Quality gate on the verified result: measures, traces its decision (on No the job's walk
 * moves onto the steps behind it) and says what the pipeline does next. A score that cannot be
 * taken fails the job rather than letting an unchecked result through; a scorer that is not there
 * at all is final, anything else may go better on a second attempt.
 */
export async function decideQualityGate(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  action: QualityGateAction,
  gate: GateBranch | undefined,
): Promise<QualityDecision> {
  const m = await measureQuality(core, job, ctl, p, action);
  const base = { minVmaf: action.minVmaf, measure: action.measure };
  if (m.kind === 'nothing') {
    traceQualityGate(core, job, ctl, p, action, gate, {
      port: 'pass',
      reason: `Quality gate: ${m.why}, nothing to score → yes`,
      findings: { ...base, nothingToMeasure: true },
    });
    return { kind: 'pass' };
  }
  if (m.kind === 'failed') {
    return {
      kind: 'fail',
      why: `quality gate: ${m.why}`,
      retry: !m.why.startsWith('VMAF scoring is not available'),
    };
  }
  const score = m.vmaf.score;
  // An upscale is scored by round trip, on its own scale and against its own minimum.
  const roundtrip = m.vmaf.mode === 'roundtrip';
  const min = roundtrip ? action.minVmafUpscaled : action.minVmaf;
  const findings = {
    ...base,
    minVmaf: min,
    vmaf: score,
    vmafModel: m.vmaf.model,
    seconds: m.seconds,
    ...(roundtrip ? { mode: 'roundtrip' as const } : {}),
  };
  const label = roundtrip ? 'VMAF (round trip)' : 'VMAF';
  if (score >= min) {
    traceQualityGate(core, job, ctl, p, action, gate, {
      port: 'pass',
      reason: `Quality gate: ${label} ${vmafText(score)}, at least ${min} → yes`,
      findings,
    });
    return { kind: 'pass' };
  }
  const why = `${label} ${vmafText(score)}, below ${min}`;
  traceQualityGate(core, job, ctl, p, action, gate, {
    port: 'else',
    reason: `Quality gate: ${why} → no`,
    findings,
  });
  return { kind: 'else', why };
}
