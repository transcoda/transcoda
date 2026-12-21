// The Encode video step's words for what the encode makes: its rate control, its bit depth and
// the picture it plans (size, deinterlaced, cropped, denoised, upscaled), from the trace's
// converted video stream.
import type { Conversion, TraceChanges } from '@transcoda/shared';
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
 * "CRF 24, at most 5.0 Mb/s" (a quality the source bitrate caps); null for neither. Encode
 * video's VMAF mode: "VMAF 95, quality decided while encoding" before the search, "CRF 27 for
 * VMAF 95" once the quality was found.
 */
export function videoRate(v: Converted): string | null {
  const kbps = v.bitrateKbps === null ? null : fmtKbps(v.bitrateKbps);
  const cap = kbps === null ? '' : `, at most ${kbps}`;
  const target = v.targetVmaf;
  if (v.quality === null && target !== undefined) {
    return `VMAF ${target}${cap}, quality decided while encoding`;
  }
  if (v.quality === null) return kbps;
  const quality = `${qualityName(v.encoder ?? '', kbps !== null)} ${v.quality}`;
  return `${quality}${target === undefined ? '' : ` for VMAF ${target}`}${cap}`;
}

export const bitDepthOf = (pixelFormat: string | null): number | null => {
  if (pixelFormat === null) return null;
  if (/(10|p010)/.test(pixelFormat)) return 10;
  if (/(12|p012)/.test(pixelFormat)) return 12;
  return 8;
};

/**
 * The picture the encode makes, for the step's after side: its height (`size`, "1080p", from the
 * scale or else the crop), what was done to it (`done`: "deinterlaced", "cropped", "denoised
 * (light)", "upscaled (lanczos)") and the sentence's verb (`encoded`: "re-encoded", "upscaled
 * to 1080p and re-encoded", or "upscaled to 1080p with FSRCNNX and re-encoded" for a shader).
 * Size and done are empty when the trace has no picture changes (the source's picture, or a trace
 * from before them).
 */
export function pictureOf(v: Converted): {
  size: string[];
  done: string[];
  encoded: string;
} {
  const f = v.videoFilters;
  const height = f?.scale?.height ?? f?.crop?.height;
  return {
    size: height === undefined ? [] : [`${height}p`],
    done: [
      ...(f?.deinterlace ? ['deinterlaced'] : []),
      ...(f?.crop ? ['cropped'] : []),
      ...(f?.denoise ? [`denoised (${f.denoise})`] : []),
      ...(f?.scale && f.upscaler ? [`upscaled (${upscalerName(f.upscaler)})`] : []),
    ],
    encoded:
      f?.scale && f.upscaler
        ? `upscaled to ${f.scale.height}p${SHADERS[f.upscaler] ? ` with ${SHADERS[f.upscaler]}` : ''} and re-encoded`
        : 're-encoded',
  };
}

/** The shader upscalers, by the names they go by; the sentence says which one ran. */
const SHADERS: Readonly<Record<string, string>> = { fsrcnnx: 'FSRCNNX', anime4k: 'Anime4K' };

const upscalerName = (u: string): string => SHADERS[u] ?? u;

/**
 * The trace's video conversion with the encoder that really ran, when the plan says another one
 * (a GPU encode that fell back to software); its quality goes with it. In Encode video's VMAF mode
 * the plan also has the quality the search found (the trace was written before it).
 */
export function ranAs(v: Converted, ran: Conversion | null | undefined): Converted {
  if (!ran || v.encoder === null) return v;
  const searched = v.quality === null && v.targetVmaf !== undefined;
  if (ran.encoder === v.encoder && !searched) return v;
  const [name, n] = ran.quality?.split(' ') ?? [];
  const q = name === undefined || name === 'VMAF' ? Number.NaN : Number(n);
  return { ...v, encoder: ran.encoder, quality: Number.isFinite(q) ? q : v.quality };
}
