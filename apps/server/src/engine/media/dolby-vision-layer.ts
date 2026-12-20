// Which enhancement layer a Dolby Vision profile 7 stream carries, for Convert Dolby Vision: a
// minimal one (MEL) adds nothing a player shows, a full one (FEL) adds picture detail that a
// conversion to profile 8.1 drops. The container's configuration record cannot tell them apart,
// so a few short samples of the stream are read with dovi_tool (docs/dev/engine.md, "Dolby Vision
// profile conversion").
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Exec } from '../../capabilities/ffmpeg.ts';

/**
 * `fel` when any sample has a full enhancement layer, `mel` when the samples have only minimal
 * ones, `none` when dovi_tool found no profile 7 metadata in them, `error` when a sample could not
 * be read.
 */
export type DolbyVisionLayerResult =
  | { kind: 'mel' }
  | { kind: 'fel' }
  | { kind: 'none' }
  | { kind: 'error'; message: string };

export interface DolbyVisionLayerInput {
  path: string;
  ffmpegPath: string;
  doviToolPath: string;
  /** The probe index of the video stream. */
  streamIndex: number;
  durationSeconds: number;
  /** A folder the samples may be written in (a folder of their own is made and removed in it). */
  scratchDir: string;
  exec: Exec;
  signal?: AbortSignal;
}

/** Where the samples start, as parts of the duration: a title's layer type does not change. */
const SAMPLE_AT = [0.2, 0.5, 0.8];
/** Seconds read per sample: about 50 frames, each with its own metadata. */
const SAMPLE_SECONDS = 2;

/** The argv that copies one sample of the stream, from `at` seconds, into a raw HEVC file. */
export function layerSampleArgs(
  input: DolbyVisionLayerInput,
  at: number,
  output: string,
): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-y',
    '-v',
    'error',
    '-ss',
    at.toFixed(3),
    '-i',
    input.path,
    '-map',
    `0:${input.streamIndex}`,
    '-t',
    String(SAMPLE_SECONDS),
    '-c:v',
    'copy',
    '-bsf:v',
    'hevc_mp4toannexb',
    '-f',
    'hevc',
    output,
  ];
}

/**
 * The layer types in `dovi_tool info --summary`'s profile line (`Profile: 7 (FEL)`, `Profiles: 7
 * (FEL, MEL), 8`): `fel` when one is FEL, `mel` when they are MEL only, `none` without profile 7.
 */
export function parseLayerSummary(stdout: string): 'mel' | 'fel' | 'none' {
  const line = /^\s*Profiles?:\s*(.*)$/m.exec(stdout)?.[1] ?? '';
  if (/\bFEL\b/.test(line)) return 'fel';
  if (/\bMEL\b/.test(line)) return 'mel';
  return 'none';
}

/** The first line of a failed run's message: what the job's reason says. */
function failure(err: unknown): string {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  const lines = typeof stderr === 'string' ? stderr.split('\n').filter((l) => l.trim()) : [];
  const text = lines.at(-1) ?? (err instanceof Error ? err.message : String(err));
  return text.trim();
}

/**
 * Reads each sample: copies it out with ffmpeg, extracts its metadata (RPUs) with dovi_tool and
 * reads dovi_tool's summary of them. The samples go in a folder of their own in `scratchDir`,
 * removed at the end. A cancel (the signal) rejects with the exec's AbortError.
 */
export async function detectDolbyVisionLayer(
  input: DolbyVisionLayerInput,
): Promise<DolbyVisionLayerResult> {
  // The transcode dir may not exist yet: no job has run since the start.
  await mkdir(input.scratchDir, { recursive: true });
  const dir = await mkdtemp(join(input.scratchDir, '.dolby-vision-'));
  const opts = input.signal ? { signal: input.signal } : {};
  try {
    const found = new Set<'mel' | 'fel' | 'none'>();
    // A file too short to sample through is read from its start.
    const starts =
      input.durationSeconds > SAMPLE_SECONDS * 4
        ? SAMPLE_AT.map((f) => f * input.durationSeconds)
        : [0];
    for (const [n, at] of starts.entries()) {
      const sample = join(dir, `sample-${n}.hevc`);
      const rpu = join(dir, `sample-${n}.rpu`);
      try {
        await input.exec(input.ffmpegPath, layerSampleArgs(input, at, sample), opts);
      } catch (err) {
        if (input.signal?.aborted) throw err;
        return { kind: 'error', message: `ffmpeg could not read a sample: ${failure(err)}` };
      }
      try {
        await input.exec(
          input.doviToolPath,
          ['extract-rpu', '--input', sample, '--rpu-out', rpu],
          opts,
        );
        const { stdout } = await input.exec(
          input.doviToolPath,
          ['info', '--summary', '--input', rpu],
          opts,
        );
        found.add(parseLayerSummary(stdout));
      } catch (err) {
        if (input.signal?.aborted) throw err;
        return { kind: 'error', message: `dovi_tool could not read a sample: ${failure(err)}` };
      }
    }
    if (found.has('fel')) return { kind: 'fel' };
    if (found.has('mel')) return { kind: 'mel' };
    return { kind: 'none' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
