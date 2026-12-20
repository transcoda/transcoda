// The pass before the encode that converts a copied Dolby Vision stream (`StreamPlan.dolbyVision`,
// Convert Dolby Vision): ffmpeg copies the stream out as raw HEVC, dovi_tool rewrites it as
// profile 8.1 without the enhancement layer, and mkvmerge puts it into the Matroska file the
// render reads it from (`dolbyVisionFile`). The rules are in docs/dev/engine.md, "Dolby Vision
// profile conversion".
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { JobRow } from '../../db/repos/jobs/jobs.ts';
import {
  dolbyVisionExtractArgs,
  dolbyVisionFile,
  dolbyVisionStreams,
  doviToolConvertArgs,
  mkvmergeArgs,
} from '../model/model.ts';
import type { JobControl } from '../queue/scheduler.ts';
import type { PipelineCore } from './core.ts';
import { type End, fail, final, type Prepared, retryable } from './types.ts';

/**
 * Each step may take this long: ten minutes, and a second for every 10 MB of the source (the
 * video is most of it), so a slow share still gets through a large file.
 */
export function dolbyVisionTimeoutMs(sizeBytes: number): number {
  return 600_000 + Math.ceil(Math.max(0, sizeBytes) / 10_000_000) * 1000;
}

/** The last line a failed tool printed, else the error's message; a timeout in words. */
function failure(err: unknown, timeoutMs: number): string {
  const e = (typeof err === 'object' && err !== null ? err : {}) as {
    killed?: unknown;
    stderr?: unknown;
    stdout?: unknown;
    message?: unknown;
  };
  if (e.killed === true)
    return `took longer than ${Math.round(timeoutMs / 60_000)} min and was stopped`;
  for (const out of [e.stderr, e.stdout]) {
    const line =
      typeof out === 'string'
        ? out
            .split('\n')
            .map((l) => l.trim())
            .findLast((l) => l.length > 0)
        : undefined;
    if (line !== undefined) return line;
  }
  return typeof e.message === 'string' ? (e.message.split('\n')[0] ?? e.message) : String(err);
}

/** mkvmerge exits 1 when it only warned: the file is written. */
const mkvmergeWarnedOnly = (err: unknown) =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 1;

/**
 * Converts every Dolby Vision stream the plan converts, one at a time, into the temp dir, with the
 * job's progress marked `measure: 'dolby-vision'`. The raw streams are removed as soon as the next
 * step has read them, so the pass needs about twice the video's size at most. Null when the
 * encode may go on (a plan without a conversion changes nothing); a failed step is retried once.
 * Throws Stop on a cancel or shutdown.
 */
export async function convertDolbyVision(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
): Promise<End | null> {
  const streams = dolbyVisionStreams(p.model);
  if (streams.length === 0) return null;
  const { config } = core.deps;
  const timeoutMs = dolbyVisionTimeoutMs(p.probe.sizeBytes);
  core.update(job, ctl, {
    progress: {
      percent: null,
      outTimeSeconds: 0,
      speed: null,
      fps: null,
      sizeBytes: null,
      etaSeconds: null,
      measure: 'dolby-vision',
    },
  });
  for (const s of streams) {
    const what = `converting the Dolby Vision of video #${s.sourceIndex}`;
    const raw = join(p.tempDir, `dolby-vision-${s.sourceIndex}.hevc`);
    const converted = join(p.tempDir, `dolby-vision-${s.sourceIndex}.8.1.hevc`);
    const frameRate = p.probe.streams.find((x) => x.index === s.sourceIndex)?.frameRate ?? null;
    const merge = mkvmergeArgs(converted, dolbyVisionFile(p.outputPath, s.sourceIndex), frameRate);
    if (merge === null) return fail(final('encode', `${what}: its frame rate is unknown`));
    const steps: { tool: string; path: string; args: string[]; done?: string }[] = [
      {
        tool: 'ffmpeg',
        path: config.ffmpegPath,
        args: dolbyVisionExtractArgs(p.realPath, s.sourceIndex, raw),
      },
      {
        tool: 'dovi_tool',
        path: config.doviToolPath,
        args: doviToolConvertArgs(raw, converted),
        done: raw,
      },
      { tool: 'mkvmerge', path: config.mkvmergePath, args: merge, done: converted },
    ];
    for (const step of steps) {
      try {
        await core.exec(step.path, step.args, ctl.signal, timeoutMs);
      } catch (err) {
        core.stopIfAborted(ctl);
        if (!(step.tool === 'mkvmerge' && mkvmergeWarnedOnly(err))) {
          return fail(
            retryable('encode', `${what}: ${step.tool} failed: ${failure(err, timeoutMs)}`),
          );
        }
      }
      core.stopIfAborted(ctl);
      if (step.done !== undefined) await rm(step.done, { force: true });
    }
  }
  core.update(job, ctl, { progress: null });
  return null;
}
