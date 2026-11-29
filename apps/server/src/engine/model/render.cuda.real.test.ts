// NVENC's GPU-frame argv against the real ffmpeg. There is no NVIDIA GPU in CI, so nothing is
// encoded: each filter chain must parse (every filter and option exists, every value is valid) and
// fail only where a GPU is needed, and the device options must fail only at creating the device.
// Runs where this ffmpeg has the CUDA filters (the image's jellyfin-ffmpeg, `pnpm test:docker`).
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { BuildModel, VideoFilters } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf, withStream } from '../testing/builders.ts';
import { fixturesAvailable, toolPaths } from '../testing/fixtures.ts';
import { modelFromProbe } from './model.ts';
import { renderArgs } from './render.ts';

const execFileAsync = promisify(execFile);
const { ffmpegPath } = toolPaths();

/** The filter names this ffmpeg lists; empty without fixtures (the real tier is off). */
function ffmpegFilters(): string[] {
  if (!fixturesAvailable()) return [];
  const out = execFileSync(ffmpegPath, ['-hide_banner', '-filters'], { encoding: 'utf8' });
  return [...out.matchAll(/^\s[T.][S.][C.]?\s+([A-Za-z0-9_]+)\s+\S+->\S+/gm)].flatMap((m) =>
    m[1] ? [m[1]] : [],
  );
}
const filters = ffmpegFilters();
const hasCuda = filters.includes('scale_cuda') && filters.includes('bwdif_cuda');

const source = probeOf([
  { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
  { type: 'audio', codec: 'aac', language: 'eng', default: true },
]);

function render(videoFilters: VideoFilters, pixelFormat: string): string[] {
  const model: BuildModel = withStream(modelFromProbe(source), 0, {
    mode: 'convert',
    codec: 'hevc',
    encoder: 'hevc_nvenc',
    quality: 24,
    pixelFormat,
    videoFilters,
  });
  return renderArgs({
    model,
    input: '/lib/a.mkv',
    output: '/tc/j/out.mkv',
    device: { kind: 'cuda', index: 0 },
    filters,
    sourceStreams: source.streams,
  });
}

/** ffmpeg's stderr for `args` (it is expected to fail: no GPU). */
async function stderrOf(args: string[]): Promise<{ code: number; stderr: string }> {
  try {
    const r = await execFileAsync(ffmpegPath, ['-nostdin', '-hide_banner', '-v', 'error', ...args]);
    return { code: 0, stderr: r.stderr };
  } catch (err) {
    const e = err as { code?: number; stderr?: string };
    return { code: e.code ?? -1, stderr: e.stderr ?? '' };
  }
}

/** A filter or option ffmpeg does not know, or a value it cannot read. */
const PARSE_ERROR =
  /No such filter|Option not found|Unable to parse|Error applying option|Error parsing|Unrecognized option|Invalid option/;

const INPUT = ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=1:duration=1'];

const CASES: [string, VideoFilters, string][] = [
  [
    'deinterlace, crop and scale to 8-bit',
    {
      deinterlace: true,
      crop: { width: 1920, height: 800, x: 0, y: 140 },
      scale: { width: 1280, height: 534 },
    },
    'yuv420p',
  ],
  ['scale to 10-bit', { scale: { width: 1280, height: 720 } }, 'yuv420p10le'],
  ['crop only', { crop: { width: 1916, height: 804, x: 2, y: 138 } }, 'p010le'],
  ['deinterlace only', { deinterlace: true }, 'nv12'],
];

describe.skipIf(!hasCuda)('NVENC GPU-frame argv with the real ffmpeg (no GPU)', () => {
  it.each(CASES)(
    '%s: the filter chain parses and stops only for want of a GPU',
    async (_n, f, pf) => {
      const args = render(f, pf);
      const chain = args[args.indexOf('-filter:0') + 1] ?? '';
      expect(chain).toMatch(/^hwupload,.*scale_cuda=/);
      const { code, stderr } = await stderrOf([
        ...INPUT,
        '-vf',
        chain,
        '-frames:v',
        '1',
        '-f',
        'null',
        '-',
      ]);
      expect(code).not.toBe(0);
      expect(stderr).not.toMatch(PARSE_ERROR);
      // hwupload has no device here (no -filter_hw_device); with one, CPU frames would upload.
      expect(stderr).toMatch(/A hardware device reference is required|dst: cuda/);
    },
  );

  it('the device options parse and fail only at creating the CUDA device (or work, on a GPU)', async () => {
    const args = render(CASES[0]?.[1] ?? {}, 'yuv420p');
    const device = args.slice(args.indexOf('pipe:1') + 1, args.indexOf('-i'));
    expect(device).toContain('-hwaccel_output_format');
    const { code, stderr } = await stderrOf([
      ...device,
      ...INPUT,
      '-frames:v',
      '1',
      '-f',
      'null',
      '-',
    ]);
    expect(stderr).not.toMatch(/Unrecognized option|Option not found/);
    if (code !== 0) expect(stderr).toMatch(/Device creation failed|Cannot load libcuda|CUDA/);
  });
});
