// VA-API's argv against the real ffmpeg. There is no VA-API device in CI, so nothing is encoded:
// each filter chain must parse (every filter and option exists, every value is valid) and fail only
// where a device is needed, the device options must fail only at creating the device, and every
// encoder option the render writes must be one the encoder lists. Runs where this ffmpeg has the
// VA-API filters (the image's jellyfin-ffmpeg, `pnpm test:docker`).
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { BuildModel, VideoFilters } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf, withStream } from '../testing/builders.ts';
import { fixturesAvailable, toolPaths } from '../testing/fixtures.ts';
import { modelFromProbe } from './model.ts';
import { type RenderInput, renderArgs } from './render.ts';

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
const hasVaapi = filters.includes('scale_vaapi') && filters.includes('deinterlace_vaapi');

const source = probeOf([
  { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
  { type: 'audio', codec: 'aac', language: 'eng', default: true },
]);

interface Plan {
  encoder: string;
  codec: 'hevc' | 'h264' | 'av1';
  pixelFormat: string;
  videoFilters?: VideoFilters;
  quality?: number | null;
  bitrateKbps?: number | null;
  profile?: string | null;
}

function render(p: Plan, extra: Partial<RenderInput> = {}): string[] {
  const model: BuildModel = withStream(modelFromProbe(source), 0, {
    mode: 'convert',
    codec: p.codec,
    encoder: p.encoder,
    quality: p.quality === undefined ? 24 : p.quality,
    bitrateKbps: p.bitrateKbps ?? null,
    pixelFormat: p.pixelFormat,
    profile: p.profile ?? null,
    ...(p.videoFilters ? { videoFilters: p.videoFilters } : {}),
  });
  return renderArgs({
    model,
    input: '/lib/a.mkv',
    output: '/tc/j/out.mkv',
    device: { kind: 'vaapi', renderNode: '/dev/dri/renderD128' },
    filters,
    sourceStreams: source.streams,
    ...extra,
  });
}

/** ffmpeg's stderr for `args` (it is expected to fail: no device). */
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
  /No such filter|Option not found|Unable to parse|Error applying option|Error parsing|Unrecognized option|Invalid option|Invalid output format/;

const INPUT = ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=1:duration=1'];

const ALL: VideoFilters = {
  deinterlace: true,
  crop: { width: 1920, height: 800, x: 0, y: 140 },
  scale: { width: 1280, height: 534 },
};

/** Each chain: the GPU-frame path and the CPU-decode path (`gpuDecode: false`), 8- and 10-bit. */
const CASES: [string, Plan, Partial<RenderInput>][] = [
  [
    'GPU frames, every change, 8-bit',
    { encoder: 'hevc_vaapi', codec: 'hevc', pixelFormat: 'yuv420p', videoFilters: ALL },
    {},
  ],
  [
    'GPU frames, scale to 10-bit',
    {
      encoder: 'hevc_vaapi',
      codec: 'hevc',
      pixelFormat: 'yuv420p10le',
      videoFilters: { scale: { width: 1280, height: 720 } },
    },
    {},
  ],
  [
    'GPU frames, crop only',
    {
      encoder: 'h264_vaapi',
      codec: 'h264',
      pixelFormat: 'yuv420p',
      videoFilters: { crop: { width: 1916, height: 804, x: 2, y: 138 } },
    },
    {},
  ],
  [
    'GPU frames, deinterlace only',
    {
      encoder: 'av1_vaapi',
      codec: 'av1',
      pixelFormat: 'nv12',
      videoFilters: { deinterlace: true },
    },
    {},
  ],
  ['GPU frames, no change', { encoder: 'hevc_vaapi', codec: 'hevc', pixelFormat: 'yuv420p' }, {}],
  [
    'CPU decode, every change, 8-bit',
    { encoder: 'hevc_vaapi', codec: 'hevc', pixelFormat: 'yuv420p', videoFilters: ALL },
    { gpuDecode: false },
  ],
  [
    'CPU decode, 10-bit, no change',
    { encoder: 'hevc_vaapi', codec: 'hevc', pixelFormat: 'yuv420p10le' },
    { gpuDecode: false },
  ],
];

/** `-name:0` options of stream 0 between its encoder and its filter. */
function encoderOptions(args: string[]): [string, string][] {
  const from = args.indexOf('-c:0') + 2;
  const to = args.indexOf('-filter:0');
  const out: [string, string][] = [];
  for (let i = from; i < to; i += 2) {
    out.push([(args[i] ?? '').replace(/^-/, '').replace(/:0$/, ''), args[i + 1] ?? '']);
  }
  return out;
}

/** Options every encoder takes (AVCodecContext's), not listed per encoder. */
const GENERIC = new Set(['b', 'maxrate', 'global_quality']);

describe.skipIf(!hasVaapi)('VA-API argv with the real ffmpeg (no device)', () => {
  it.each(CASES)(
    '%s: the filter chain parses and stops only for want of a device',
    async (_n, plan, extra) => {
      const args = render(plan, extra);
      const chain = args[args.indexOf('-filter:0') + 1] ?? '';
      expect(chain).toMatch(/hwupload/);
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
      // hwupload has no device here (no -filter_hw_device); with one, the frames would upload.
      expect(stderr).toMatch(/A hardware device reference is required/);
    },
  );

  it.each([
    ['GPU frames', {}],
    ['CPU decode', { gpuDecode: false }],
    ["ffmpeg's default device", { device: { kind: 'cuda', index: 0 } }],
  ] as [string, Partial<RenderInput>][])(
    'the device options (%s) parse and fail only at creating the VA-API device',
    async (_n, extra) => {
      const args = render(
        { encoder: 'hevc_vaapi', codec: 'hevc', pixelFormat: 'yuv420p', videoFilters: ALL },
        extra,
      );
      const device = args.slice(args.indexOf('pipe:1') + 1, args.indexOf('-i'));
      expect(device).toContain('-init_hw_device');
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
      if (code !== 0) expect(stderr).toMatch(/Device creation failed|No VA display|VAAPI/);
    },
  );

  it.each([
    ['hevc_vaapi', 'hevc', 'yuv420p10le', 'main10'],
    ['h264_vaapi', 'h264', 'yuv420p', 'baseline'],
    ['av1_vaapi', 'av1', 'yuv420p', null],
  ] as const)(
    '%s: every encoder option the render writes is one the encoder has',
    (encoder, codec, pixelFormat, profile) => {
      const help = execFileSync(ffmpegPath, ['-hide_banner', '-h', `encoder=${encoder}`], {
        encoding: 'utf8',
      });
      const listed = new Set([...help.matchAll(/^\s+-([a-z_]+)\s+</gm)].map((m) => m[1]));
      const values = new Set([...help.matchAll(/^\s{5}(\w+)\s+-?\d+\s+E/gm)].map((m) => m[1]));
      for (const rate of [
        { quality: 24, bitrateKbps: null },
        { quality: null, bitrateKbps: 4000 },
        { quality: 24, bitrateKbps: 4000 },
      ]) {
        const args = render({ encoder, codec, pixelFormat, profile, ...rate });
        for (const [name, value] of encoderOptions(args)) {
          expect(GENERIC.has(name) || listed.has(name), `${encoder} -${name}`).toBe(true);
          if (name === 'rc_mode' || name === 'profile') expect(values).toContain(value);
        }
      }
    },
  );
});
