// What an encode's output size depends on besides the source: the video encoder and its
// settings, read from ffmpeg arguments the same way for a measured result's stored command line
// and for a plan the estimate builds, so the two can be compared.
import { VIDEO_ENCODERS, yuv420Depth } from '../model/model.ts';

/** A video encode's encoder and the settings that shape its size, in the order rendered. */
export interface EncodeSignature {
  encoder: string;
  /** `crf 24`, `preset medium`, `10-bit`, `scale 1920x1080`, `deinterlace`; never a bitrate cap. */
  settings: string[];
}

/**
 * Per-stream flags that say nothing about the size: the codec flag itself (the encoder), the GPU
 * a hardware encoder runs on, and the stream's tags.
 */
const NOT_SETTINGS: ReadonlySet<string> = new Set(['c', 'gpu', 'disposition']);

/**
 * The flags of a bitrate cap: `-maxrate`, its `-bufsize`, and the bitrate an encoder sets beside a
 * quality (a hardware target under the cap, NVENC's zero, libaom's constrained-quality ceiling).
 * Encode video caps a quality only for Never increase bitrate, at each file's own source bitrate,
 * so the cap follows from the source rather than shaping the kind, as a crop does; with it in, no
 * two files would ever be of one kind. A target bitrate without a quality (`-b` alone, Encode
 * video's bitrate mode) is a setting.
 */
const CAP_FLAGS: ReadonlySet<string> = new Set(['maxrate', 'bufsize', 'b']);

/** The constant-quality flags of the encoders `VIDEO_ENCODERS` lists. */
const QUALITY_FLAGS = ['crf', 'cq', 'qp', 'global_quality'];

/** `key=value` pairs of a filter's options (`w=1920:h=1080`). */
function optionsOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of text.split(':')) {
    const eq = part.indexOf('=');
    if (eq > 0) out.set(part.slice(0, eq), part.slice(eq + 1));
    else if (part !== '') out.set(part, '');
  }
  return out;
}

/**
 * The pixel format as its bit depth (`10-bit`), so an encode that converted on the CPU
 * (`-pix_fmt p010le`) and one that converted on an Intel GPU (`vpp_qsv=format=p010`) compare
 * equal; a format without a known depth as it is.
 */
function formatSetting(pixelFormat: string): string {
  const depth = yuv420Depth(pixelFormat);
  return depth === null ? `pix_fmt ${pixelFormat}` : `${depth}-bit`;
}

/**
 * The size-shaping parts of a video filter chain (`-filter:N`). Cropping is left out: auto crop
 * is measured per file (a test encode had it, the estimate cannot), and black bars cost little.
 */
function filterSettings(chain: string): string[] {
  const out: string[] = [];
  for (const filter of chain.split(',')) {
    const eq = filter.indexOf('=');
    const name = eq === -1 ? filter : filter.slice(0, eq);
    const opts = optionsOf(eq === -1 ? '' : filter.slice(eq + 1));
    if (name === 'crop') continue;
    if (name === 'bwdif' || name === 'yadif') out.push('deinterlace');
    else if (name === 'scale') out.push(`scale ${opts.get('w')}x${opts.get('h')}`);
    else if (name === 'vpp_qsv') {
      if (opts.has('deinterlace')) out.push('deinterlace');
      if (opts.has('w') && opts.has('h')) out.push(`scale ${opts.get('w')}x${opts.get('h')}`);
      const format = opts.get('format');
      if (format !== undefined) out.push(formatSetting(format === 'p010' ? 'p010le' : format));
    } else out.push(name);
  }
  return out;
}

/**
 * The signature of the first video encode in `args` (ffmpeg arguments, as rendered): the stream
 * whose `-c:N` names a video encoder, and every `-<flag>:N` of that output stream but a bitrate
 * cap (`CAP_FLAGS`). Null when the arguments encode no video (a remux, a copy).
 */
export function signatureOf(args: readonly string[]): EncodeSignature | null {
  let index: string | null = null;
  let encoder = '';
  for (let i = 0; i < args.length - 1; i++) {
    const m = /^-c:(\d+)$/.exec(args[i] as string);
    if (m && VIDEO_ENCODERS.has(args[i + 1] as string)) {
      index = m[1] as string;
      encoder = args[i + 1] as string;
      break;
    }
  }
  if (index === null) return null;
  const capped = ['maxrate', ...QUALITY_FLAGS].some((f) => args.includes(`-${f}:${index}`));
  const settings: string[] = [];
  for (let i = 0; i < args.length - 1; i++) {
    const m = /^-([A-Za-z_][\w-]*):(\d+)$/.exec(args[i] as string);
    if (!m || m[2] !== index) continue;
    const name = m[1] as string;
    const value = args[i + 1] as string;
    i++;
    if (NOT_SETTINGS.has(name) || (capped && CAP_FLAGS.has(name))) continue;
    if (name === 'filter') settings.push(...filterSettings(value));
    else if (name === 'pix_fmt') settings.push(formatSetting(value));
    else settings.push(`${name} ${value}`);
  }
  return { encoder, settings };
}

/** The key two signatures compare by. */
export function signatureKey(s: EncodeSignature): string {
  return [s.encoder, ...s.settings].join('\u0000');
}

/**
 * A stored command line back into its arguments: the inverse of `renderCommandLine`, which
 * quotes an argument in single quotes (a quote inside as `'\''`) unless it is plain.
 */
export function commandArgs(line: string): string[] {
  const args: string[] = [];
  let current = '';
  let started = false;
  let quoted = false;
  let escaped = false;
  for (const ch of line) {
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (quoted) {
      if (ch === "'") quoted = false;
      else current += ch;
    } else if (ch === "'") {
      quoted = true;
      started = true;
    } else if (ch === '\\') {
      // Only `'\''` escapes in this format: the backslash quotes the next quote.
      escaped = true;
      started = true;
    } else if (ch === ' ') {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}
