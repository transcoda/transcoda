// The per-encoder part of the render: each video encoder's rate-control, speed and profile flags,
// which change with ffmpeg versions, and the profiles each can be asked for. Internal to model/:
// code outside imports it through model.ts (render.ts re-exports RenderError).
import type { StreamPlan } from '@transcoda/sdk';
import { renderQuality } from './quality-target.ts';

/** A model that cannot be rendered safely; the pipeline fails the job with `render: <message>`. */
export class RenderError extends Error {
  override name = 'RenderError';
}

/**
 * Per-stream encoder flags (rate control, speed, profile). `profile` is the encoder's own name for
 * the stream's profile, already checked against its pixel format.
 */
type EncoderArgs = (i: number, s: StreamPlan, profile: string | null) => string[];

export function opt(name: string, i: number, value: string | number | null): string[] {
  return value === null ? [] : [`-${name}:${i}`, String(value)];
}

/** Normalised profile (see normalizeProfile) → the encoder's own name and its bit depth. */
type Profiles = Record<string, { name: string; bitDepth: number }>;

const BASELINE = { name: 'baseline', bitDepth: 8 };
const MAIN = { name: 'main', bitDepth: 8 };
const HIGH = { name: 'high', bitDepth: 8 };
const MAIN10 = { name: 'main10', bitDepth: 10 };

/** The profiles each encoder can be asked for; a profile on any other encoder is a RenderError. */
const PROFILES: Record<string, Profiles> = {
  libx264: {
    baseline: BASELINE,
    'constrained-baseline': BASELINE,
    main: MAIN,
    high: HIGH,
    high10: { name: 'high10', bitDepth: 10 },
  },
  libx265: { main: MAIN, main10: MAIN10, main12: { name: 'main12', bitDepth: 12 } },
  hevc_nvenc: { main: MAIN, main10: MAIN10 },
  h264_nvenc: { baseline: BASELINE, 'constrained-baseline': BASELINE, main: MAIN, high: HIGH },
  hevc_qsv: { main: MAIN, main10: MAIN10 },
  h264_qsv: { baseline: BASELINE, main: MAIN, high: HIGH },
  hevc_vaapi: { main: MAIN, main10: MAIN10 },
  // VA-API has no plain baseline; constrained baseline is what a baseline decoder plays.
  h264_vaapi: {
    baseline: { name: 'constrained_baseline', bitDepth: 8 },
    'constrained-baseline': { name: 'constrained_baseline', bitDepth: 8 },
    main: MAIN,
    high: HIGH,
  },
};

/**
 * Bit depth of a 4:2:0 pixel format; null for anything else (no supported profile fits it).
 * Target checks use it too, so a converted stream's bit depth means the same in both places.
 */
export function yuv420Depth(pixelFormat: string): number | null {
  if (/^(yuv420p|yuvj420p|nv12)$/.test(pixelFormat)) return 8;
  if (/^(yuv420p10|p010)(le|be)$/.test(pixelFormat)) return 10;
  if (/^(yuv420p12|p012)(le|be)$/.test(pixelFormat)) return 12;
  return null;
}

/**
 * The encoder's name for the stream's profile, checked against its pixel format: libx265
 * silently downgrades and libx264 refuses a profile whose bit depth does not match.
 */
export function profileName(s: StreamPlan, encoder: string): string | null {
  if (s.profile === null) return null;
  const profile = PROFILES[encoder]?.[s.profile];
  if (!profile) throw new RenderError(`profile ${s.profile} is not supported by ${encoder}`);
  if (s.pixelFormat === null) throw new RenderError(`profile ${s.profile} needs a pixel format`);
  if (yuv420Depth(s.pixelFormat) !== profile.bitDepth) {
    throw new RenderError(
      `profile ${s.profile} (${profile.bitDepth}-bit 4:2:0) does not fit pixel format ${s.pixelFormat}`,
    );
  }
  return profile.name;
}

const kbps = (n: number) => `${n}k`;

/**
 * A video stream's rate control: `quality` alone is constant quality, `bitrateKbps` alone a target
 * bitrate, and both are capped quality (the bitrate is the most the encoder may spend).
 */
type Rate =
  | { kind: 'quality'; quality: number }
  | { kind: 'bitrate'; kbps: number }
  | { kind: 'capped'; quality: number; kbps: number }
  | null;

function rateOf(s: StreamPlan): Rate {
  // VMAF mode before the search: the search's first try (quality-target.ts).
  const quality = renderQuality(s);
  if (quality !== null && s.bitrateKbps !== null) {
    return { kind: 'capped', quality, kbps: s.bitrateKbps };
  }
  if (quality !== null) return { kind: 'quality', quality };
  if (s.bitrateKbps !== null) return { kind: 'bitrate', kbps: s.bitrateKbps };
  return null;
}

/** A VBV ceiling: maxrate with a two-second-ish buffer (x264 ignores a maxrate without one). */
const ceiling = (i: number, max: number) => [
  `-maxrate:${i}`,
  kbps(max),
  `-bufsize:${i}`,
  kbps(max * 2),
];

/** crf for quality; a VBV ceiling caps it (x264, x265 and SVT-AV1 all honour one with crf). */
function crfRate(i: number, s: StreamPlan): string[] {
  const rate = rateOf(s);
  if (rate === null) return [];
  if (rate.kind === 'bitrate') return [`-b:${i}`, kbps(rate.kbps)];
  return [
    `-crf:${i}`,
    String(rate.quality),
    ...(rate.kind === 'capped' ? ceiling(i, rate.kbps) : []),
  ];
}

const crfPreset: EncoderArgs = (i, s) => [...crfRate(i, s), ...opt('preset', i, s.preset)];
// NVENC's constqp ignores a maxrate, so capped quality is VBR with a constant-quality target.
const nvenc: EncoderArgs = (i, s, profile) => {
  const rate = rateOf(s);
  const args =
    rate === null
      ? []
      : rate.kind === 'quality'
        ? [`-rc:${i}`, 'constqp', `-qp:${i}`, String(rate.quality)]
        : rate.kind === 'bitrate'
          ? [`-rc:${i}`, 'vbr', `-b:${i}`, kbps(rate.kbps)]
          : [
              `-rc:${i}`,
              'vbr',
              `-cq:${i}`,
              String(rate.quality),
              `-b:${i}`,
              '0',
              ...ceiling(i, rate.kbps),
            ];
  return [...args, ...opt('preset', i, s.preset), ...opt('profile', i, profile)];
};
// QSV: global_quality alone is ICQ, a bitrate alone VBR. A quality with a bitrate below the maxrate
// is QVBR (a bitrate equal to the maxrate would pick CBR), so the target sits 1k under the cap.
const qsv: EncoderArgs = (i, s, profile) => {
  const rate = rateOf(s);
  const args =
    rate === null
      ? []
      : rate.kind === 'quality'
        ? [`-global_quality:${i}`, String(rate.quality)]
        : rate.kind === 'bitrate'
          ? [`-b:${i}`, kbps(rate.kbps)]
          : [
              `-global_quality:${i}`,
              String(rate.quality),
              `-b:${i}`,
              kbps(Math.max(1, rate.kbps - 1)),
              ...ceiling(i, rate.kbps),
            ];
  return [...args, ...opt('preset', i, s.preset), ...opt('profile', i, profile)];
};
/**
 * VA-API rate control. No presets. A quality alone is constant QP (`-rc_mode CQP` with `qpFlag`).
 * Otherwise ffmpeg picks the first mode the driver has: a bitrate alone tries AVBR, VBR, then CBR;
 * a quality with a bitrate tries QVBR (the quality, capped). A driver without QVBR encodes at the
 * quality without the cap (ICQ or CQP): the cap is Encode video's "never above the source"
 * guard, and failing every such job over to software would cost more than a quality encode that
 * may, rarely, land above it (#369 checks QVBR on Mesa). The target sits 1k under the cap, so
 * ffmpeg never takes CBR at the cap. `scale` maps the node's quality to the encoder's; the
 * result is at least 1, since ffmpeg reads a QP or global_quality of 0 as "unset" and uses the
 * encoder's default instead.
 */
function vaapiRate(qpFlag: 'qp' | 'global_quality', scale: (q: number) => number): EncoderArgs {
  return (i, s, profile) => {
    const rate = rateOf(s);
    const args =
      rate === null
        ? []
        : rate.kind === 'quality'
          ? [`-rc_mode:${i}`, 'CQP', `-${qpFlag}:${i}`, String(Math.max(1, scale(rate.quality)))]
          : rate.kind === 'bitrate'
            ? [`-b:${i}`, kbps(rate.kbps)]
            : [
                `-global_quality:${i}`,
                String(Math.max(1, scale(rate.quality))),
                `-b:${i}`,
                kbps(Math.max(1, rate.kbps - 1)),
                `-maxrate:${i}`,
                kbps(rate.kbps),
              ];
    return [...args, ...opt('profile', i, profile)];
  };
}

/**
 * AV1 over VA-API has no -qp: CQP reads global_quality as a quantizer index (0–255). The node's
 * quality is on the 0–63 scale of the software AV1 encoders' crf, which libaom maps to the index
 * as 4 × q (63 is 255), so the same number means about the same quality on either encoder.
 */
const av1VaapiQuality = (q: number): number => (q >= 63 ? 255 : Math.max(0, q * 4));

/** Rate-control, speed and profile flags per video encoder: the part that changes with ffmpeg versions. */
const ENCODER_ARGS: Record<string, EncoderArgs> = {
  libx264: (i, s, profile) => [...crfPreset(i, s, profile), ...opt('profile', i, profile)],
  // x265 takes its profile through x265-params.
  libx265: (i, s, profile) => [
    ...crfPreset(i, s, profile),
    ...opt('x265-params', i, profile === null ? null : `profile=${profile}`),
  ],
  libsvtav1: crfPreset,
  // libaom: crf with a zero bitrate is constant quality, with a nonzero one constrained quality
  // (that bitrate is the ceiling); its speed knob is cpu-used.
  'libaom-av1': (i, s) => [
    ...opt('crf', i, renderQuality(s)),
    ...opt(
      'b',
      i,
      s.bitrateKbps === null ? (renderQuality(s) === null ? null : '0') : kbps(s.bitrateKbps),
    ),
    ...opt('cpu-used', i, s.preset),
  ],
  hevc_nvenc: nvenc,
  h264_nvenc: nvenc,
  hevc_qsv: qsv,
  h264_qsv: qsv,
  // H.264 and HEVC: the quality is the QP (0–52), on the scale the node already uses.
  hevc_vaapi: vaapiRate('qp', (q) => q),
  h264_vaapi: vaapiRate('qp', (q) => q),
  av1_vaapi: vaapiRate('global_quality', av1VaapiQuality),
};

/** The video encoders the render knows rate-control flags for (`-c:N <encoder>`). */
export const VIDEO_ENCODERS: ReadonlySet<string> = new Set(Object.keys(ENCODER_ARGS));

/** A video stream's rate-control, speed and profile flags for its encoder; none for one not listed. */
export function encoderFlags(
  encoder: string,
  i: number,
  s: StreamPlan,
  profile: string | null,
): string[] {
  return ENCODER_ARGS[encoder]?.(i, s, profile) ?? [];
}
