// Encode video's rate control: quality, bitrate or a VMAF target, and the source-bitrate cap.
import type { ProbeResult, StreamPlan } from '@transcoda/sdk';
import { fmtKbps, type ProbeStream } from '@transcoda/shared';
import { qualityName } from '../../engine/model/model.ts';

/** The probe's stream a planned stream comes from. */
export function sourceOf(probe: ProbeResult, s: StreamPlan): ProbeStream | undefined {
  return probe.streams.find((p) => p.index === s.sourceIndex);
}

/** Whole kbps of a measured rate (never rounded up, so a cap stays at or under the source). */
export const wholeKbps = (kbps: number | null | undefined) =>
  kbps === null || kbps === undefined || kbps < 1 ? null : Math.floor(kbps);

/**
 * A video stream's source bitrate, and whether it is the whole file's: mkv streams written by
 * ffmpeg carry none, and the file's rate (video plus every other stream) still bounds the video.
 */
export function sourceBitrate(
  probe: ProbeResult,
  s: StreamPlan,
): { kbps: number; whole: boolean } | null {
  const own = wholeKbps(sourceOf(probe, s)?.bitrateKbps);
  if (own !== null) return { kbps: own, whole: false };
  const file = wholeKbps(probe.bitrateKbps);
  return file === null ? null : { kbps: file, whole: true };
}

/**
 * Encode video's rate control as a plan: quality alone (constant quality), a bitrate alone (target
 * bitrate), or both (capped quality: render gives the encoder the bitrate as its ceiling). With
 * neverIncreaseBitrate the source bitrate caps either mode.
 */
export function videoRate(
  settings: {
    rateControl: 'quality' | 'bitrate' | 'vmaf';
    quality: number;
    targetVmaf: number;
    bitrateKbps: number;
    neverIncreaseBitrate: boolean;
    preset: string;
  },
  encoder: string,
  source: { kbps: number; whole: boolean } | null,
): {
  quality: number | null;
  targetVmaf?: number;
  bitrateKbps: number | null;
  how: string;
  note: string;
} {
  const cap = settings.neverIncreaseBitrate ? source : null;
  const note =
    settings.neverIncreaseBitrate && source === null ? '; source bitrate unknown, not capped' : '';
  if (settings.rateControl === 'bitrate') {
    const capped = cap !== null && settings.bitrateKbps > cap.kbps;
    const kbps = capped ? cap.kbps : settings.bitrateKbps;
    const why = capped
      ? `, capped from ${fmtKbps(settings.bitrateKbps)} at the ${cap.whole ? 'whole file’s' : 'source'} bitrate`
      : '';
    return {
      quality: null,
      bitrateKbps: kbps,
      how: `${encoder} ${fmtKbps(kbps)} ${settings.preset}${why}`,
      note,
    };
  }
  const ceiling =
    cap === null
      ? ''
      : `, at most ${fmtKbps(cap.kbps)}${cap.whole ? ': the whole file’s bitrate' : ''}`;
  if (settings.rateControl === 'vmaf') {
    // The quality is found while encoding (pipeline/quality-search.ts): null until then.
    return {
      quality: null,
      targetVmaf: settings.targetVmaf,
      bitrateKbps: cap?.kbps ?? null,
      how: `${encoder} VMAF ${settings.targetVmaf} ${settings.preset}${ceiling}, quality decided while encoding`,
      note,
    };
  }
  return {
    quality: settings.quality,
    bitrateKbps: cap?.kbps ?? null,
    how: `${encoder} ${qualityName(encoder, cap !== null)} ${settings.quality} ${settings.preset}${ceiling}`,
    note,
  };
}
