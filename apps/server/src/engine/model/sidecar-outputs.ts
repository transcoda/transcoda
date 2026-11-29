// Subtitle tracks written to files next to the video (`BuildModel.sidecarOutputs`): which source
// codecs can be written and how, the file names, the extraction argv and the diff lines.
import { join } from 'node:path';
import type { BuildModel, SidecarOutput } from '@transcoda/sdk';

/**
 * How a source subtitle codec is written to a file: the muxer, whether it is copied or converted
 * to SubRip, and the file extension; null when ffmpeg cannot write it to a file players read next
 * to a video. VobSub (`dvd_subtitle`) has no `.idx`/`.sub` muxer in ffmpeg, and DVB subtitles no
 * file format at all.
 */
export function sidecarFormatOf(
  codec: string,
): { format: SidecarOutput['format']; codec: SidecarOutput['codec']; ext: string } | null {
  switch (codec) {
    case 'subrip':
      return { format: 'srt', codec: 'copy', ext: 'srt' };
    case 'mov_text':
    case 'text':
      return { format: 'srt', codec: 'srt', ext: 'srt' };
    case 'ass':
      return { format: 'ass', codec: 'copy', ext: 'ass' };
    // The old SSA codec id: the ass muxer takes only ASS, so it is converted (styles are kept).
    case 'ssa':
      return { format: 'ass', codec: 'ass', ext: 'ass' };
    case 'webvtt':
      return { format: 'webvtt', codec: 'copy', ext: 'vtt' };
    case 'hdmv_pgs_subtitle':
      return { format: 'sup', codec: 'copy', ext: 'sup' };
    default:
      return null;
  }
}

/** The extension a written file has, from its muxer. */
export function sidecarExtension(format: SidecarOutput['format']): string {
  return format === 'webvtt' ? 'vtt' : format;
}

/**
 * A file name with no folder in it: what `SidecarOutput.file` must be before anything is written
 * under it (a model is plain data; this is checked again at the write).
 */
export function isPlainFileName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    name !== '.' &&
    name !== '..' &&
    !name.startsWith('.') &&
    !/[/\\\0]/.test(name)
  );
}

/** Where the n-th (0-based) subtitle file is extracted to in the job's temp dir. */
export function sidecarTempPath(tempDir: string, n: number, out: SidecarOutput): string {
  return join(tempDir, `extract-${n + 1}.${sidecarExtension(out.format)}`);
}

/**
 * One ffmpeg run that writes every subtitle file of the model from the source, each as its own
 * output: `-map 0:<index> -c:s <codec> -f <format> <path>`. The source is read once.
 */
export function sidecarExtractArgs(
  input: string,
  outputs: readonly SidecarOutput[],
  paths: readonly string[],
): string[] {
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', input];
  for (const [n, out] of outputs.entries()) {
    args.push(
      '-map',
      `0:${out.sourceIndex}`,
      '-c:s',
      out.codec,
      '-f',
      out.format,
      paths[n] as string,
    );
  }
  return args;
}

/** `write subtitle #3 to Example.en.srt (convert mov_text→srt)`, one per file, in model order. */
export function sidecarOutputLines(model: BuildModel): string[] {
  return (model.sidecarOutputs ?? []).map((out) => {
    const convert = out.codec === 'copy' ? '' : ` (convert ${out.label.codec}→${out.codec})`;
    return `write subtitle #${out.sourceIndex} to ${out.file}${convert}`;
  });
}
