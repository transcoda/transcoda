// Dolby Vision profile conversion (`StreamPlan.dolbyVision`, core's Convert Dolby Vision): the
// commands of the pass that converts a copied stream before the encode, the file it leaves in the
// job's temp dir, and how the plan names it. The rules are in docs/dev/engine.md, "Dolby Vision
// profile conversion".
import { dirname, join } from 'node:path';
import type { BuildModel, DolbyVisionConversion, StreamPlan } from '@transcoda/sdk';
import { isExtraStream, kept } from './streams.ts';

/** The kept streams the plan converts, in output order. */
export function dolbyVisionStreams(model: BuildModel): StreamPlan[] {
  return kept(model).filter((s) => s.dolbyVision !== undefined);
}

/**
 * The converted stream's file: in the folder the encode writes its output to (the job's temp
 * dir), so the render names the same file whether or not the pass has run yet.
 */
export function dolbyVisionFile(output: string, sourceIndex: number): string {
  return join(dirname(output), `dolby-vision-${sourceIndex}.mkv`);
}

/** Why the render cannot write this stream's conversion; null when it can. */
export function dolbyVisionProblem(s: StreamPlan): string | null {
  if (s.dolbyVision === undefined) return null;
  const what = `${s.type} #${s.sourceIndex}`;
  if (s.type !== 'video' || s.codec !== 'hevc' || isExtraStream(s)) {
    return `${what} is not an HEVC video of the source and cannot be converted to Dolby Vision profile 8.1`;
  }
  if (s.mode !== 'copy') {
    return `${what} is encoded and cannot be converted to Dolby Vision profile 8.1 (only a copied stream keeps its Dolby Vision)`;
  }
  const c: Partial<DolbyVisionConversion> = s.dolbyVision;
  if (
    c.from !== 7 ||
    c.to !== '8.1' ||
    (c.enhancementLayer !== 'mel' && c.enhancementLayer !== 'fel')
  ) {
    return `${what} has an unsupported Dolby Vision conversion`;
  }
  return null;
}

/**
 * `Dolby Vision profile 7 → 8.1 (minimal enhancement layer dropped)`; a full enhancement layer
 * says that its detail is lost.
 */
export function dolbyVisionNote(c: DolbyVisionConversion): string {
  const layer =
    c.enhancementLayer === 'fel'
      ? 'full enhancement layer dropped: its detail is lost'
      : 'minimal enhancement layer dropped';
  return `Dolby Vision profile ${c.from} → ${c.to} (${layer})`;
}

/** Copies the source's video stream into a raw HEVC (Annex B) file, the form dovi_tool reads. */
export function dolbyVisionExtractArgs(
  input: string,
  sourceIndex: number,
  output: string,
): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-map',
    `0:${sourceIndex}`,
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
 * dovi_tool's mode 2 rewrites every RPU as profile 8.1 metadata (the mapping to the enhancement
 * layer removed), and `--discard` drops the enhancement layer's NAL units: the result is the
 * HDR10 base layer with profile 8.1 metadata. Mode 2 is the conversion dovi_tool's author names as
 * the correct one for profile 7.
 */
export function doviToolConvertArgs(input: string, output: string): string[] {
  return ['--mode', '2', 'convert', '--discard', '--input', input, '--output', output];
}

/**
 * A raw HEVC stream has no timestamps, and ffmpeg's raw HEVC demuxer cannot work them out for a
 * stream with B-frames, so mkvmerge puts it into Matroska: it reads the frame order from the
 * stream, takes the frame rate given here, and writes the Dolby Vision configuration record from
 * the RPUs. Null when the frame rate is unknown.
 */
export function mkvmergeArgs(
  input: string,
  output: string,
  frameRate: number | null,
): string[] | null {
  const rate = defaultDuration(frameRate);
  if (rate === null) return null;
  return ['--quiet', '--output', output, '--default-duration', `0:${rate}`, input];
}

/**
 * mkvmerge's `--default-duration` for a probed frame rate: the NTSC rates (23.976, 29.97, 59.94,
 * …) as their exact fractions, `24000/1001p`, any other as frames per second, `25p`. Null for an
 * unknown or unusable rate.
 */
export function defaultDuration(frameRate: number | null): string | null {
  if (frameRate === null || !Number.isFinite(frameRate) || frameRate <= 0 || frameRate > 300) {
    return null;
  }
  const ntsc = Math.round((frameRate * 1001) / 1000);
  if (Math.abs((ntsc * 1000) / 1001 - frameRate) < 0.001 && Math.abs(ntsc - frameRate) > 0.001) {
    return `${ntsc * 1000}/1001p`;
  }
  const whole = Math.round(frameRate);
  if (Math.abs(whole - frameRate) < 0.001) return `${whole}p`;
  return `${Number(frameRate.toFixed(6))}p`;
}
