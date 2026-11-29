// The Encode video step's words for what the encode makes: its rate control, its bit depth and
// the picture it plans (size, deinterlaced, cropped), from the trace's converted video stream.
import type { TraceChanges } from '@transcoda/shared';
import { fmtKbps } from '../../lib/rate.ts';

type Converted = TraceChanges['converted'][number];

/**
 * The quality option's name, as the encoder calls it. Capped (a quality with a bitrate), NVENC
 * encodes VBR with a constant-quality target (CQ) and VA-API tries QVBR (a quality level).
 */
function qualityName(encoder: string, capped: boolean): string {
  if (encoder.endsWith('_nvenc')) return capped ? 'CQ' : 'QP';
  if (encoder.endsWith('_vaapi')) return capped ? 'Q' : 'QP';
  return encoder.endsWith('_qsv') ? 'Q' : 'CRF';
}

/**
 * A video conversion's rate control: "CRF 24", "3.0 Mb/s" (a target bitrate) or
 * "CRF 24, at most 5.0 Mb/s" (a quality the source bitrate caps); null for neither.
 */
export function videoRate(v: Converted): string | null {
  const kbps = v.bitrateKbps === null ? null : fmtKbps(v.bitrateKbps);
  if (v.quality === null) return kbps;
  const quality = `${qualityName(v.encoder ?? '', kbps !== null)} ${v.quality}`;
  return kbps === null ? quality : `${quality}, at most ${kbps}`;
}

export const bitDepthOf = (pixelFormat: string | null): number | null => {
  if (pixelFormat === null) return null;
  if (/(10|p010)/.test(pixelFormat)) return 10;
  if (/(12|p012)/.test(pixelFormat)) return 12;
  return 8;
};

/**
 * The picture the encode makes, for the step's after side: its height (`size`, "1080p", from the
 * scale or else the crop) and what was done to it (`done`: "deinterlaced", "cropped"). Both are
 * empty when the trace has no picture changes (the source's picture, or a trace from before them).
 */
export function pictureOf(v: Converted): { size: string[]; done: string[] } {
  const f = v.videoFilters;
  const height = f?.scale?.height ?? f?.crop?.height;
  return {
    size: height === undefined ? [] : [`${height}p`],
    done: [...(f?.deinterlace ? ['deinterlaced'] : []), ...(f?.crop ? ['cropped'] : [])],
  };
}
