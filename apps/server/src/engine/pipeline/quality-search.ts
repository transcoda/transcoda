// Encode video's VMAF mode: before the encode, find the quality that reaches the target VMAF by
// encoding short samples of the source with the real encoder (the slot's device) and scoring each
// against the source with the scoring ffmpeg. The rules are in docs/dev/engine.md, "Quality search".
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { BuildModel, StreamPlan } from '@transcoda/sdk';
import { defaultExec } from '../../capabilities/ffmpeg.ts';
import type { JobRow } from '../../db/repos/jobs/jobs.ts';
import { sampleSegments, scoreVmaf, type VmafSegment } from '../encode/vmaf.ts';
import {
  awaitsQualitySearch,
  filteredSize,
  nextQuality,
  pickQuality,
  QUALITY_SEARCH_SAMPLES,
  QUALITY_SEARCH_STEPS,
  type QualityTry,
  qualityName,
  qualityRange,
  type RenderDevice,
  RenderError,
  renderArgs,
  renderCommandLine,
  shownSize,
} from '../model/model.ts';
import type { JobControl } from '../queue/scheduler.ts';
import type { PipelineCore } from './core.ts';
import { vmafText } from './quality-gate.ts';
import {
  type End,
  fail,
  final,
  message,
  PASS_LOG_ARGS,
  type Prepared,
  renderInputOf,
  retryable,
} from './types.ts';

/** One sample encode may take this long (a few seconds of video, even 4K in software). */
const SAMPLE_TIMEOUT_MS = 10 * 60_000;

/**
 * The model a sample encodes: the searched video alone, at `quality`, into Matroska (any codec
 * fits); every other stream and extra input is left out.
 */
export function sampleModel(model: BuildModel, index: number, quality: number): BuildModel {
  return {
    ...model,
    container: 'mkv',
    extraInputs: [],
    streams: model.streams.map((s, i) => (i === index ? { ...s, quality } : { ...s, keep: false })),
  };
}

/** The last lines of a failed ffmpeg's stderr, for a reason. */
function stderrTail(err: unknown): string {
  return String((err as { stderr?: unknown } | null)?.stderr ?? '')
    .trim()
    .split('\n')
    .slice(-2)
    .join(' | ');
}

/**
 * `VMAF 95.3 on 5 samples at crf 27 (tried crf 24: 96.8, crf 28: 94.1, crf 27: 95.3)`: what the
 * search found, for the plan.
 */
function searchNote(
  name: string,
  count: number,
  tried: readonly QualityTry[],
  q: number,
  vmaf: number,
) {
  const tries = tried.map((t) => `${name} ${t.quality}: ${vmafText(t.vmaf)}`).join(', ');
  const samples = count === 1 ? 'the whole file' : `${count} samples`;
  return `VMAF ${vmafText(vmaf)} on ${samples} at ${name} ${q} (tried ${tries})`;
}

/**
 * Finds the quality of the plan's video stream in VMAF mode (`StreamPlan.targetVmaf` with no
 * quality yet), with the job's progress marked `measure: 'quality'`, then renders the argv again
 * with it and notes the search in the plan. Null when the encode may go on; a plan without such a
 * stream changes nothing. Throws Stop on a cancel or shutdown.
 */
export async function searchQuality(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
): Promise<End | null> {
  // Each searched stream gets its quality, so the next call finds the next one (or none).
  for (;;) {
    const before = p.model;
    const end = await searchOne(core, job, ctl, p);
    if (end !== null || p.model === before) return end;
  }
}

/** Searches the first stream still awaiting its quality; leaves `p.model` as it is without one. */
async function searchOne(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
): Promise<End | null> {
  const index = p.model.streams.findIndex(
    (s) => s.keep && (s.input ?? 0) === 0 && awaitsQualitySearch(s),
  );
  const s = p.model.streams[index] as StreamPlan | undefined;
  if (s === undefined || s.targetVmaf === undefined) return null;
  const target = s.targetVmaf;
  const what = `finding the quality for VMAF ${target}`;
  const vmaf = core.deps.capabilities().vmaf;
  if (vmaf?.available !== true) {
    const why = vmaf?.available === false ? vmaf.error : 'not probed';
    return fail(final('encode', `${what}: VMAF scoring is not available (${why})`));
  }
  const src = p.probe.streams.find((x) => x.index === s.sourceIndex);
  const size = filteredSize(s.videoFilters, src ? shownSize(src) : null);
  if (size === null) return fail(final('encode', `${what}: the video's size is unknown`));
  const { config } = core.deps;
  // Encoded where the encode runs: the slot's GPU, else the Encoding device setting.
  const device: RenderDevice | undefined = p.slot?.device ?? core.renderDevice().device;
  const segments: VmafSegment[] = sampleSegments(
    p.probe.durationSeconds,
    QUALITY_SEARCH_SAMPLES.count,
    QUALITY_SEARCH_SAMPLES.seconds,
  );
  const name = qualityName(s.encoder, s.bitrateKbps !== null);
  const range = qualityRange(s.codec);
  const tried: QualityTry[] = [];
  let lastWrite = Number.NEGATIVE_INFINITY;
  const report = (fraction: number) => {
    if (ctl.signal.aborted) return;
    const t = core.deps.now().getTime();
    if (fraction < 1 && t - lastWrite < 1000) return;
    lastWrite = t;
    core.update(job, ctl, {
      progress: {
        percent: Math.round(Math.min(1, fraction) * 1000) / 10,
        outTimeSeconds: 0,
        speed: null,
        fps: null,
        sizeBytes: null,
        etaSeconds: null,
        measure: 'quality',
      },
    });
  };
  report(0);
  const files = segments.map((_, i) => join(p.tempDir, `quality-sample-${i}.mkv`));
  for (
    let q = nextQuality(range, target, tried);
    q !== null;
    q = nextQuality(range, target, tried)
  ) {
    await core.waitWhilePaused(ctl);
    const step = tried.length;
    const at = (part: number) => report((step + part) / QUALITY_SEARCH_STEPS);
    // The samples, encoded as the encode will be (filters, pixel format, cap), at this quality.
    for (const [i, segment] of segments.entries()) {
      // A pause holds the search between samples (each is a few seconds of video).
      await core.waitWhilePaused(ctl);
      let args: string[];
      try {
        args = [
          '-loglevel',
          'error',
          ...renderArgs({
            ...renderInputOf(p),
            model: sampleModel(p.model, index, q),
            output: files[i] as string,
            seek: { start: segment.start, duration: segment.duration },
            ...(device ? { device } : {}),
          }),
        ];
      } catch (err) {
        if (!(err instanceof RenderError)) throw err;
        return fail(final('encode', `render: ${err.message}`));
      }
      try {
        await core.exec(config.ffmpegPath, args, ctl.signal, SAMPLE_TIMEOUT_MS);
      } catch (err) {
        core.stopIfAborted(ctl);
        const tail = stderrTail(err);
        return fail(
          retryable(
            'encode',
            `${what}: encoding a sample at ${name} ${q} failed${tail ? `: ${tail}` : ''}`,
          ),
        );
      }
      core.stopIfAborted(ctl);
      at((i + 1) / (2 * segments.length));
    }
    let score: number;
    try {
      ({ score } = await scoreVmaf(
        {
          reference: p.realPath,
          referenceStream: s.sourceIndex,
          distorted: files[0] as string,
          distortedStream: 0,
          size,
          ...(s.videoFilters ? { filters: s.videoFilters } : {}),
          segments: segments.map((seg, i) => ({ ...seg, distorted: files[i] as string })),
          durationSeconds: null,
        },
        {
          ffmpegPath: vmaf.path,
          exec: core.deps.exec ?? defaultExec,
          signal: ctl.signal,
          onProgress: (f) => at(0.5 + f / 2),
        },
      ));
    } catch (err) {
      core.stopIfAborted(ctl);
      return fail(retryable('encode', `${what}: ${message(err)}`));
    }
    core.stopIfAborted(ctl);
    tried.push({ quality: q, vmaf: score });
  }
  await Promise.all(files.map((f) => rm(f, { force: true })));
  const pick = pickQuality(target, tried);
  if (pick === null) return fail(final('encode', `${what}: nothing was tried`));
  if (!pick.reached) {
    core.renderWarn(
      job,
      p,
      `no quality the search tried reached VMAF ${target}: encoded at ${name} ${pick.quality}, which scored ${vmafText(pick.vmaf)} on the samples`,
    );
  }
  const model: BuildModel = {
    ...p.model,
    streams: p.model.streams.map((x, i) => (i === index ? { ...x, quality: pick.quality } : x)),
  };
  const note = searchNote(name, segments.length, tried, pick.quality, pick.vmaf);
  const before = p.planNotes.notes[index];
  p.planNotes.notes[index] = before ? `${before}; ${note}` : note;
  p.model = model;
  p.plan = p.replan(model);
  try {
    p.args = [
      ...PASS_LOG_ARGS,
      ...renderArgs({ ...renderInputOf(p), ...(device ? { device } : {}) }),
    ];
  } catch (err) {
    if (!(err instanceof RenderError)) throw err;
    return fail(final('encode', `render: ${err.message}`));
  }
  p.command = renderCommandLine(config.ffmpegPath, p.args);
  core.update(job, ctl, { progress: null });
  return null;
}
