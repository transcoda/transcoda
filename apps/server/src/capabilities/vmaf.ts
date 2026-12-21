// The startup probe of the ffmpeg run only to score VMAF (TRANSCODA_VMAF_FFMPEG_PATH). The image
// bundles a second ffmpeg for it, because jellyfin-ffmpeg has no libvmaf (docs/dev/engine.md,
// "VMAF scoring"). Anything wrong makes VMAF unavailable; it never stops the server.
import type { VmafCapability } from '@transcoda/contract';
import { defaultExec, type Exec, parseFilters, parseVersion } from './ffmpeg.ts';

/**
 * The built-in libvmaf models the scorer uses: HD and below, 4K, and the NEG ("no enhancement
 * gain") model for an upscale's round trip, which does not reward sharpening.
 */
export const VMAF_MODELS = ['vmaf_v0.6.1', 'vmaf_4k_v0.6.1', 'vmaf_v0.6.1neg'] as const;
export type VmafModel = (typeof VMAF_MODELS)[number];

/** One second of two grey frames scored with `model`: proves the model is built in and loads. */
export function modelCheckArgs(model: VmafModel): string[] {
  const grey = 'color=c=gray:s=64x64:r=1:d=1';
  return [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    grey,
    '-f',
    'lavfi',
    '-i',
    grey,
    '-lavfi',
    `[0:v][1:v]libvmaf=model=version=${model}`,
    '-f',
    'null',
    '-',
  ];
}

/**
 * A short reason from ffmpeg's stderr: the line that names libvmaf when there is one (the last
 * line is often only "Error : Invalid argument"), else the last line, without the `[x @ 0x…]`
 * prefixes.
 */
function reason(err: unknown): string {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  const lines =
    typeof stderr === 'string'
      ? stderr
          .split('\n')
          .map((l) => l.replace(/^(?:\[[^\]]*\]\s*)+/, '').trim())
          .filter((l) => l.length > 0)
      : [];
  const line = lines.findLast((l) => /vmaf/i.test(l)) ?? lines.at(-1);
  return line ?? (err instanceof Error ? err.message : String(err));
}

/**
 * Probes the scoring ffmpeg: its version, the `libvmaf` filter, and that every model in
 * VMAF_MODELS loads. Never throws: a missing binary, a build without libvmaf or a model that does
 * not load becomes `available: false` with the reason.
 */
export async function probeVmaf(path: string, exec: Exec = defaultExec): Promise<VmafCapability> {
  let version: string;
  try {
    version = parseVersion((await exec(path, ['-hide_banner', '-version'])).stdout);
    const filters = parseFilters((await exec(path, ['-hide_banner', '-filters'])).stdout);
    if (!filters.includes('libvmaf')) {
      return { available: false, path, error: 'this ffmpeg has no libvmaf filter' };
    }
  } catch (e) {
    return { available: false, path, error: reason(e) };
  }
  for (const model of VMAF_MODELS) {
    try {
      await exec(path, modelCheckArgs(model));
    } catch (e) {
      return { available: false, path, error: `VMAF model ${model}: ${reason(e)}` };
    }
  }
  return { available: true, path, version, models: [...VMAF_MODELS] };
}
