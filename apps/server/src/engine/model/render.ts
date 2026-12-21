// Renders a BuildModel to an ffmpeg argv. Version-specific encoder flags live in encoders.ts.
import { isAbsolute, join } from 'node:path';
import type { BuildModel, StreamPlan } from '@transcoda/sdk';
import type { ProbeStream } from '@transcoda/shared';
import { dolbyVisionFile, dolbyVisionProblem, dolbyVisionStreams } from './dolby-vision.ts';
import { encoderFlags, opt, profileName, RenderError, yuv420Depth } from './encoders.ts';
import {
  cpuFilterChain,
  cpuOnly,
  cudaFilter,
  cudaFiltersNeeded,
  filterProblem,
  type GpuFormat,
  hasFilters,
  qsvFilter,
  type ShaderChain,
  type Size,
  vaapiFilter,
  vaapiFiltersNeeded,
  vaapiUploadChain,
} from './filters.ts';
import {
  checkLoudnessTarget,
  type LoudnessMeasurements,
  loudnessFilter,
  loudnessKey,
} from './loudness.ts';
import {
  type EncodeFiles,
  inputPlaceholder,
  isPlaceholder,
  OUTPUT_PLACEHOLDER,
  type RenderedArgs,
  resolveArgs,
} from './placeholders.ts';
import {
  isShaderUpscaler,
  SHADER_FILES,
  SHADER_NAMES,
  type ShaderGpu,
  type ShaderSetup,
  shaderGpu,
  vulkanInitArgs,
} from './shaders.ts';
import { containerCanHold, coverFile, isExtraStream, isMkvCover, kept } from './streams.ts';

export { RenderError };

/** Subtitle codec → the ffmpeg encoder that writes it. */
const SUBTITLE_ENCODERS: Record<string, string> = { subrip: 'srt' };

/** NVENC's own option naming the CUDA device it encodes on. */
function deviceArgs(encoder: string, i: number, device: RenderDevice | undefined): string[] {
  return device?.kind === 'cuda' && encoder.endsWith('_nvenc') ? opt('gpu', i, device.index) : [];
}

/** The ffmpeg encoder that writes a converted stream (`-c:N <encoder>`). */
function streamEncoder(s: StreamPlan): string {
  if (s.type === 'subtitle') return s.encoder ?? SUBTITLE_ENCODERS[s.codec] ?? s.codec;
  return s.encoder ?? s.codec;
}

/**
 * Every ffmpeg encoder the render of `model` runs, by the name ffmpeg logs it under. Error lines
 * from these are the output's even when a source decoder shares the name.
 */
export function renderEncoders(model: BuildModel): Set<string> {
  return new Set(
    kept(model).flatMap((s) =>
      s.mode === 'convert' && s.type !== 'data' ? [streamEncoder(s)] : [],
    ),
  );
}

/**
 * The loudnorm chain of a normalized audio stream (see loudness.ts); empty for any other stream.
 * Without `measured` (a plan before the measure pass) loudnorm runs in one pass; with it, every
 * normalized stream must have its measurement.
 */
function loudnessArgs(s: StreamPlan, i: number, measured?: LoudnessMeasurements): string[] {
  if (s.loudness === undefined || s.type !== 'audio') return [];
  if (s.mode !== 'convert') {
    throw new RenderError(`audio #${s.sourceIndex} is copied and cannot be loudness-normalized`);
  }
  if (isExtraStream(s)) {
    throw new RenderError(`audio #${s.sourceIndex} from an extra input cannot be normalized`);
  }
  const bad = checkLoudnessTarget(s.loudness);
  if (bad !== null) throw new RenderError(`audio #${s.sourceIndex}: ${bad}`);
  if (measured === undefined) return [`-filter:${i}`, loudnessFilter(s, null)];
  const m = measured.get(loudnessKey(s));
  if (m === undefined) {
    throw new RenderError(`audio #${s.sourceIndex} has no loudness measurement`);
  }
  return [`-filter:${i}`, loudnessFilter(s, m)];
}

/**
 * How a video stream's frames reach its encoder when a GPU takes part (see gpuFrames): QSV, CUDA
 * or VA-API frames from the GPU decode, or (`vaapi-upload`) frames decoded on the CPU and uploaded
 * to the VA-API device after the CPU filters.
 */
type GpuFrame =
  | { kind: 'qsv'; format: 'nv12' | 'p010' }
  | { kind: 'cuda'; format: GpuFormat; source: Size }
  | { kind: 'vaapi'; format: GpuFormat; source: Size }
  | { kind: 'vaapi-upload'; format: GpuFormat | null };

function codecArgs(
  s: StreamPlan,
  i: number,
  device?: RenderDevice,
  gpu?: GpuFrame,
  loudness?: LoudnessMeasurements,
  shader?: ShaderChain,
): string[] {
  // Checked first: a copied stream that asks for normalization is refused, never copied as it is.
  const normalize = loudnessArgs(s, i, loudness);
  // Data streams (timecode, metadata tracks) are always copied; nothing can encode them.
  if (s.mode === 'copy' || s.type === 'data') return [`-c:${i}`, 'copy'];
  if (s.type === 'subtitle') return [`-c:${i}`, streamEncoder(s)];
  const encoder = streamEncoder(s);
  const profile = profileName(s, encoder);
  const args = [`-c:${i}`, encoder];
  if (s.type === 'video') {
    args.push(...encoderFlags(encoder, i, s, profile), ...deviceArgs(encoder, i, device));
  }
  if (s.type === 'audio') {
    args.push(...opt('b', i, s.bitrateKbps === null ? null : `${s.bitrateKbps}k`));
    args.push(...opt('ac', i, s.channels));
    args.push(...normalize);
  }
  // Frames on the GPU: one vpp_qsv (QSV) or one CUDA chain ending in scale_cuda (NVENC) does
  // the picture changes and the format. Anywhere else the picture changes run on the CPU, ahead
  // of the pixel format conversion (filters.ts).
  if (gpu?.kind === 'qsv') return [...args, `-filter:${i}`, qsvFilter(s.videoFilters, gpu.format)];
  if (gpu?.kind === 'cuda') {
    return [...args, `-filter:${i}`, cudaFilter(s.videoFilters, gpu.format, gpu.source)];
  }
  // VA-API encoders take only VA-API surfaces, so there is no -pix_fmt: scale_vaapi or the
  // format before hwupload sets it.
  if (gpu?.kind === 'vaapi') {
    return [...args, `-filter:${i}`, vaapiFilter(s.videoFilters, gpu.format, gpu.source)];
  }
  if (gpu?.kind === 'vaapi-upload') {
    return [...args, `-filter:${i}`, vaapiUploadChain(s.videoFilters, gpu.format, shader)];
  }
  const chain = s.type === 'video' ? cpuFilterChain(s.videoFilters, shader) : null;
  if (chain !== null) args.push(`-filter:${i}`, chain);
  args.push(...opt('pix_fmt', i, s.pixelFormat));
  return args;
}

/**
 * The codec flags of one planned stream as the encode writes them at output index `i`, on the
 * default device: `-c:i <encoder>`, its rate control, filters and pixel format. What a measured
 * result's command line can be compared by (the likely-savings estimate).
 */
export function streamCodecArgs(s: StreamPlan, i: number): string[] {
  return codecArgs(s, i);
}

function metadataArgs(s: StreamPlan, i: number): string[] {
  const args: string[] = [];
  // Always written: ffmpeg copies the source stream's tags, so a cleared language must be `und`.
  args.push(`-metadata:s:${i}`, `language=${s.language ?? 'und'}`);
  args.push(`-metadata:s:${i}`, `title=${s.title ?? ''}`);
  const flags = [
    ...(s.default ? ['default'] : []),
    ...(s.forced ? ['forced'] : []),
    ...(s.attachedPic ? ['attached_pic'] : []),
    ...s.dispositions,
  ];
  args.push(`-disposition:${i}`, flags.length > 0 ? flags.join('+') : '0');
  return args;
}

/**
 * The GPU a job decodes and encodes on: CUDA's index (ffmpeg runs with PCI bus order), an Intel
 * GPU's DRM render node (QSV, or VA-API when a node names a `*_vaapi` encoder) or an AMD GPU's
 * render node (VA-API).
 */
export type RenderDevice =
  | { kind: 'cuda'; index: number }
  | { kind: 'qsv'; renderNode: string }
  | { kind: 'vaapi'; renderNode: string };

/** The vendor of a device; null for none (ffmpeg's default). */
export function deviceVendor(d: RenderDevice | null): 'nvidia' | 'intel' | 'amd' | null {
  if (!d) return null;
  return d.kind === 'cuda' ? 'nvidia' : d.kind === 'qsv' ? 'intel' : 'amd';
}

export interface RenderInput {
  model: BuildModel;
  input: string;
  output: string;
  /**
   * For an mkv output: source index → absolute path of each kept cover's image, extracted
   * beforehand with `coverExtractArgs` (ffmpeg can only attach files, not input streams).
   */
  coverFiles?: ReadonlyMap<number, string>;
  /**
   * Extra input number (1-based) → absolute path of the private copy ffmpeg reads. The original
   * sidecar path is never given to ffmpeg; every extra input needs an entry.
   */
  extraInputFiles?: ReadonlyMap<number, string>;
  /** Absent: ffmpeg's default device (the only GPU, or CUDA device 0). */
  device?: RenderDevice;
  /**
   * The measure pass's results for the normalized audio streams (`StreamPlan.loudness`), which
   * the encode needs every one of. Absent: a plan before the measure pass, which normalizes in
   * one pass (what a plan-only dry run shows).
   */
  loudness?: LoudnessMeasurements;
  /**
   * False: no GPU frames. The source decodes on the CPU where it could decode on the Intel GPU or
   * into VA-API surfaces, and NVENC's frames come back to system memory, so the picture changes
   * run on the CPU (the retry after the GPU path failed). Absent: see `qsvFrames`, `cudaFrames`
   * and `vaapiFrames`.
   */
  gpuDecode?: boolean;
  /**
   * The source's probed streams (input 0). NVENC's and VA-API's GPU frames need each filtered
   * stream's decoded size and rotation (`cudaFrames`, `vaapiFrames`); absent, the picture changes
   * run on the CPU.
   */
  sourceStreams?: readonly ProbeStream[];
  /**
   * The filters this ffmpeg has (`ffmpeg -filters`). Absent: unknown, so no path that needs a
   * CUDA or VA-API filter (`cudaFrames`, `vaapiFrames`).
   */
  filters?: readonly string[];
  /**
   * Read only this part of the source (`-ss`/`-t` on input 0): a quality search's sample encode.
   * Absent: the whole file.
   */
  seek?: { start: number; duration: number };
  /**
   * The shaders folder and where libplacebo runs (shaders.ts), for a stream with a shader
   * upscaler. Absent: such a stream is a RenderError.
   */
  shaders?: ShaderSetup;
}

/** ffmpeg demuxer for a sidecar subtitle codec (`ssa` is read by the ass demuxer). */
const SIDECAR_DEMUXERS: Record<string, string> = {
  subrip: 'srt',
  ass: 'ass',
  ssa: 'ass',
  webvtt: 'webvtt',
  hdmv_pgs_subtitle: 'sup',
};

/** The ffmpeg argv that copies stream `sourceIndex` (a cover) of `input` into an image file. */
export function coverExtractArgs(input: string, sourceIndex: number, output: string): string[] {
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
    '-c',
    'copy',
    '-frames:v',
    '1',
    '-f',
    'image2',
    output,
  ];
}

/** `-attach` plus filename/mimetype for each mkv cover, at the output indices after `first`. */
function coverArgs(
  covers: StreamPlan[],
  first: number,
  files: RenderInput['coverFiles'],
  ref: (path: string) => string,
): string[] {
  return covers.flatMap((s, n) => {
    const path = files?.get(s.sourceIndex);
    if (path === undefined) {
      throw new RenderError(`cover video #${s.sourceIndex} needs its extracted image file`);
    }
    if (!isAbsolute(path)) throw new RenderError(`cover path is not absolute: ${path}`);
    const { ext, mimetype } = coverFile(s.codec);
    const i = first + n;
    const name = n === 0 ? `cover.${ext}` : `cover-${s.sourceIndex}.${ext}`;
    return [
      '-attach',
      ref(path),
      `-metadata:s:${i}`,
      `mimetype=${mimetype}`,
      `-metadata:s:${i}`,
      `filename=${name}`,
    ];
  });
}

/** Per GPU-encoded stream, how its frames stay on the GPU (replacing its `-pix_fmt`). */
type GpuFrames = Map<StreamPlan, GpuFrame>;

/** The model's own args set up a device or hwaccel: the render then adds none of its own. */
function ownsDevice(model: BuildModel): boolean {
  const own = [...model.globalArgs, ...model.inputArgs];
  return (
    own.includes('-hwaccel') ||
    own.includes('-init_hw_device') ||
    own.includes('-hwaccel_device') ||
    own.includes('-filter_hw_device') ||
    own.includes('-vaapi_device')
  );
}

/**
 * When the source can decode on the Intel GPU and stay there: a QSV device, no device or hwaccel
 * of the model's own, and every converted video stream encoded with QSV from the source at a known
 * 8- or 10-bit 4:2:0 format, with no filter that runs only on the CPU (`cpuOnly`). GPU frames
 * reach no CPU filter, so the format conversion is `vpp_qsv=format=nv12|p010` on the GPU. Null keeps the CPU decode (measured on an Arc A310: the CPU
 * decode starved a parallel NVENC job on a 4-core box). A source the GPU cannot decode (4:2:2, say)
 * fails as a GPU failure, which tries another GPU, then this GPU with `gpuDecode: false`, then
 * software.
 */
function qsvFrames(
  model: BuildModel,
  streams: StreamPlan[],
  device?: RenderDevice,
): GpuFrames | null {
  if (device?.kind !== 'qsv') return null;
  const own = [...model.globalArgs, ...model.inputArgs];
  if (own.includes('-hwaccel') || own.includes('-init_hw_device')) return null;
  const videos = streams.filter((s) => s.type === 'video' && s.mode === 'convert');
  const frames: GpuFrames = new Map();
  for (const s of videos) {
    if (!s.encoder?.endsWith('_qsv') || (s.input ?? 0) !== 0 || s.pixelFormat === null) return null;
    if (cpuOnly(s.videoFilters)) return null;
    const depth = yuv420Depth(s.pixelFormat);
    if (depth !== 8 && depth !== 10) return null;
    frames.set(s, { kind: 'qsv', format: depth === 8 ? 'nv12' : 'p010' });
  }
  return frames.size > 0 ? frames : null;
}

/**
 * When NVENC's frames stay on the GPU from decode to encode (`-hwaccel_output_format cuda`), with
 * the picture changes on the GPU (filters.ts `cudaFilter`): no QSV device, no device or hwaccel of
 * the model's own, a picture change on some stream, and every converted video stream encoded with
 * NVENC from the source at a known 8- or 10-bit 4:2:0 format and no CPU-only filter (`cpuOnly`: a
 * denoise or an upscaler), from a probed stream of known size that is not rotated (ffmpeg turns
 * only system-memory frames upright, and the plan's sizes are the upright picture's). This ffmpeg must have every filter the chains use. Null keeps the CPU
 * filters (frames back in system memory, as before), which is also the retry when the GPU path
 * fails (`gpuDecode: false`). A source the GPU cannot decode needs no retry: ffmpeg decodes it on
 * the CPU and the chain's hwupload takes its frames to the GPU.
 */
function cudaFrames(model: BuildModel, streams: StreamPlan[], r: RenderInput): GpuFrames | null {
  if (r.gpuDecode === false || r.device?.kind === 'qsv' || ownsDevice(model)) return null;
  const { filters, sourceStreams } = r;
  if (filters === undefined || sourceStreams === undefined) return null;
  const videos = streams.filter((s) => s.type === 'video' && s.mode === 'convert');
  if (!videos.some((s) => hasFilters(s.videoFilters))) return null;
  const frames: GpuFrames = new Map();
  for (const s of videos) {
    if (!s.encoder?.endsWith('_nvenc') || (s.input ?? 0) !== 0 || s.pixelFormat === null)
      return null;
    if (cpuOnly(s.videoFilters)) return null;
    const depth = yuv420Depth(s.pixelFormat);
    if (depth !== 8 && depth !== 10) return null;
    const src = sourceStreams.find((p) => p.index === s.sourceIndex);
    if (src?.width == null || src.height == null) return null;
    if (Math.round(src.rotation ?? 0) % 360 !== 0) return null;
    if (cudaFiltersNeeded(s.videoFilters).some((f) => !filters.includes(f))) return null;
    const source = { width: src.width, height: src.height };
    frames.set(s, { kind: 'cuda', format: depth === 8 ? 'nv12' : 'p010', source });
  }
  return frames;
}

/** A converted video stream encoded with VA-API. */
const isVaapi = (s: StreamPlan) =>
  s.type === 'video' && s.mode === 'convert' && (s.encoder?.endsWith('_vaapi') ?? false);

/**
 * How each VA-API stream's frames reach its encoder, which takes only VA-API surfaces. Null when
 * no stream encodes with VA-API, or the model sets up its own device or hwaccel (it then brings
 * its own upload too, as before VA-API had a path of its own).
 *
 * GPU frames (`-hwaccel_output_format vaapi`, the picture changes in `vaapiFilter`) when the
 * source can decode into them: decode not turned off (`gpuDecode: false`, the retry), every
 * converted video stream encoded with VA-API from the source at a known 8- or 10-bit 4:2:0 format
 * and no CPU-only filter (`cpuOnly`),
 * from a probed stream of known size that is not rotated (ffmpeg turns only system-memory frames
 * upright), and this ffmpeg has every filter the chain uses. A source the GPU cannot decode needs
 * no retry for that: ffmpeg decodes it on the CPU and the chain's hwupload takes its frames up.
 *
 * Otherwise each VA-API stream decodes on the CPU, runs the CPU filters and is uploaded
 * (`vaapiUploadChain`). A pixel format the encoders cannot take (VA-API encodes 4:2:0 as nv12 or
 * p010) is a RenderError: it would fail on any GPU.
 */
function vaapiFrames(model: BuildModel, streams: StreamPlan[], r: RenderInput): GpuFrames | null {
  const vaapi = streams.filter(isVaapi);
  if (vaapi.length === 0 || ownsDevice(model)) return null;
  const formats = new Map<StreamPlan, GpuFormat | null>();
  for (const s of vaapi) {
    const depth = s.pixelFormat === null ? null : yuv420Depth(s.pixelFormat);
    if (s.pixelFormat !== null && depth !== 8 && depth !== 10) {
      throw new RenderError(
        `video #${s.sourceIndex}: ${s.encoder} encodes 8- or 10-bit 4:2:0 only, not ${s.pixelFormat}`,
      );
    }
    formats.set(s, depth === null ? null : depth === 8 ? 'nv12' : 'p010');
  }
  const upload = (): GpuFrames =>
    new Map([...formats].map(([s, format]) => [s, { kind: 'vaapi-upload', format }]));
  const { filters, sourceStreams } = r;
  if (r.gpuDecode === false || filters === undefined || sourceStreams === undefined) {
    return upload();
  }
  const videos = streams.filter((s) => s.type === 'video' && s.mode === 'convert');
  const frames: GpuFrames = new Map();
  for (const s of videos) {
    const format = formats.get(s);
    if (!format || (s.input ?? 0) !== 0 || cpuOnly(s.videoFilters)) return upload();
    const src = sourceStreams.find((p) => p.index === s.sourceIndex);
    if (src?.width == null || src.height == null) return upload();
    if (Math.round(src.rotation ?? 0) % 360 !== 0) return upload();
    if (vaapiFiltersNeeded(s.videoFilters).some((f) => !filters.includes(f))) return upload();
    // scale_vaapi passes frames through untouched when the size and format stay the same, which
    // would drop a crop that only marks the frame's crop fields: such a crop runs on the CPU.
    const out = s.videoFilters?.scale ?? s.videoFilters?.crop;
    if (s.videoFilters?.crop && out?.width === src.width && out.height === src.height) {
      return upload();
    }
    frames.set(s, { kind: 'vaapi', format, source: { width: src.width, height: src.height } });
  }
  return frames;
}

/**
 * How the GPU-encoded streams' frames reach their encoders: VA-API's (see vaapiFrames), else
 * QSV's (see qsvFrames) or NVENC's (see cudaFrames) when they stay on the GPU.
 */
function gpuFrames(model: BuildModel, streams: StreamPlan[], r: RenderInput): GpuFrames | null {
  const vaapi = vaapiFrames(model, streams, r);
  if (vaapi !== null) return vaapi;
  if (r.gpuDecode === false) return null;
  return qsvFrames(model, streams, r.device) ?? cudaFrames(model, streams, r);
}

/**
 * The VA-API device: `va`, on the render node of the job's GPU (an AMD GPU's, or an Intel GPU's
 * when a node names a `*_vaapi` encoder there), else on ffmpeg's default (the first render node
 * it can open). The filters' hwupload uses it too. With GPU frames the source decodes on the
 * same device into VA-API surfaces.
 */
function vaapiDeviceArgs(device: RenderDevice | undefined, frames: GpuFrames): string[] {
  const node = device && device.kind !== 'cuda' ? `:${device.renderNode}` : '';
  const decode = [...frames.values()].some((f) => f.kind === 'vaapi');
  return [
    '-init_hw_device',
    `vaapi=va${node}`,
    '-filter_hw_device',
    'va',
    ...(decode
      ? ['-hwaccel', 'vaapi', '-hwaccel_output_format', 'vaapi', '-hwaccel_device', 'va']
      : []),
  ];
}

/**
 * `-hwaccel cuda` for the source when a video stream is encoded with NVENC, so the GPU decodes it
 * as well as encoding it (on a 4-core box the CPU decode, not NVENC, set the pace). Frames come back
 * to system memory, so pixel formats and filters work as before, and ffmpeg decodes on the CPU
 * where the GPU has no decoder for the codec. A model that already picks a `-hwaccel` keeps its own.
 * With a device, the decode runs on the GPU that encodes (`-hwaccel_device`). With CUDA `frames`
 * (see `cudaFrames`) the frames stay on the GPU instead (`-hwaccel_output_format cuda`), and one
 * named CUDA device serves the decode and the filters (`-init_hw_device`, `-filter_hw_device`).
 * A QSV device with a QSV encode opens that Intel GPU for the encoders instead. With `frames`
 * (see `qsvFrames`) the source also decodes on it into GPU frames (`-hwaccel_output_format qsv`;
 * ffmpeg decodes on the CPU where the GPU cannot); otherwise it decodes on the CPU. A model's own
 * `-hwaccel qsv` without a device decodes on that same Intel GPU (`-hwaccel_device qsv`). A model
 * that opens or names its own device, or picks another `-hwaccel`, keeps its setup, and the QSV
 * encoder then uses ffmpeg's default Intel device. A VA-API encode opens its own device (see
 * vaapiDeviceArgs), never together with NVENC or QSV.
 */
function gpuDeviceArgs(
  model: BuildModel,
  streams: StreamPlan[],
  device: RenderDevice | undefined,
  frames: GpuFrames | null,
): string[] {
  const own = [...model.globalArgs, ...model.inputArgs];
  const encodes = (suffix: string) =>
    streams.some((s) => s.type === 'video' && s.mode === 'convert' && s.encoder?.endsWith(suffix));
  if (frames && [...frames.values()].some((f) => f.kind.startsWith('vaapi'))) {
    // One device setup per encode: VA-API's cannot be mixed with NVENC's or QSV's.
    if (encodes('_nvenc') || encodes('_qsv')) {
      throw new RenderError('a VA-API encode cannot share the encode with NVENC or QSV');
    }
    return vaapiDeviceArgs(device, frames);
  }
  const hwaccel = own.includes('-hwaccel') ? own[own.indexOf('-hwaccel') + 1] : undefined;
  // A model that opens or names its own device keeps its own setup, as for NVENC below.
  const ownDevice = own.includes('-init_hw_device') || own.includes('-hwaccel_device');
  if (device?.kind === 'qsv' && encodes('_qsv') && !ownDevice) {
    const open = [
      '-init_hw_device',
      `qsv=qsv:hw,child_device=${device.renderNode}`,
      '-filter_hw_device',
      'qsv',
    ];
    // The model's own `-hwaccel qsv` decodes on the device we opened, so decode and encode share it.
    if (hwaccel === 'qsv') return [...open, '-hwaccel_device', 'qsv'];
    // Any other `-hwaccel` of the model's keeps its own setup.
    if (hwaccel === undefined)
      return [...open, ...(frames ? ['-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv'] : [])];
  }
  if (own.includes('-hwaccel')) return [];
  if (!encodes('_nvenc')) return [];
  const cuda = frames && [...frames.values()].some((f) => f.kind === 'cuda');
  if (cuda) {
    // One named CUDA device for the decode and the filters (hwupload); NVENC encodes on the
    // device of the frames it gets.
    const at = device?.kind === 'cuda' ? `:${device.index}` : '';
    return [
      '-init_hw_device',
      `cuda=cuda${at}`,
      '-filter_hw_device',
      'cuda',
      '-hwaccel',
      'cuda',
      '-hwaccel_output_format',
      'cuda',
      '-hwaccel_device',
      'cuda',
    ];
  }
  const index = device?.kind === 'cuda' ? ['-hwaccel_device', String(device.index)] : [];
  return ['-hwaccel', 'cuda', ...index];
}

/**
 * Each shader-upscaled video stream's chain (its shader file, and nv12 or p010 by the encode's
 * bit depth), and the GPU whose Vulkan device runs them (shaders.ts shaderGpu). Null when no
 * stream upscales with a shader. A RenderError without the shader setup, or where libplacebo does
 * not run on the encode's GPU.
 */
function shaderChains(
  streams: StreamPlan[],
  r: RenderInput,
): { gpu: ShaderGpu; chains: Map<StreamPlan, ShaderChain> } | null {
  const chains = new Map<StreamPlan, ShaderChain>();
  let name = '';
  for (const s of streams) {
    const upscaler =
      s.type === 'video' && s.mode === 'convert' ? s.videoFilters?.upscaler : undefined;
    if (!isShaderUpscaler(upscaler)) continue;
    name ||= SHADER_NAMES[upscaler];
    if (!r.shaders) throw new RenderError(`${name} upscaling needs the shaders and a Vulkan GPU`);
    const depth = s.pixelFormat === null ? 8 : yuv420Depth(s.pixelFormat);
    chains.set(s, {
      path: join(r.shaders.dir, SHADER_FILES[upscaler]),
      format: depth === 10 ? 'p010' : 'nv12',
    });
  }
  if (chains.size === 0 || !r.shaders) return null;
  const at = shaderGpu(r.shaders, r.device);
  if ('error' in at) throw new RenderError(`${name} upscaling needs a Vulkan GPU: ${at.error}`);
  return { gpu: at.gpu, chains };
}

/**
 * The device args with the Vulkan device a shader upscale runs on (shaders.ts vulkanInitArgs) as
 * the filters' device: hwupload sends the frames to it. Any other `-filter_hw_device` goes; the
 * frames reach the encoder from system memory, which finds its own device by type. A VA-API
 * upload derives Vulkan from its device, and its hwupload takes that device back (filters.ts
 * vaapiUploadChain).
 */
function withVulkan(
  args: string[],
  shaders: ReturnType<typeof shaderChains>,
  frames: GpuFrames | null,
): string[] {
  if (shaders === null) return args;
  const rest = args.filter(
    (a, n) => a !== '-filter_hw_device' && args[n - 1] !== '-filter_hw_device',
  );
  const vaapi = [...(frames?.values() ?? [])].some((f) => f.kind === 'vaapi-upload');
  return [...rest, ...vulkanInitArgs(shaders.gpu, vaapi), '-filter_hw_device', 'vk'];
}

/** ffmpeg global/input options that take no value; a token after one cannot be its value. */
const BOOLEAN_FLAGS = new Set([
  '-y',
  '-n',
  '-re',
  '-stdin',
  '-nostdin',
  '-hide_banner',
  '-stats',
  '-nostats',
  '-benchmark',
  '-benchmark_all',
  '-dump',
  '-hex',
  '-xerror',
  '-ignore_unknown',
  '-copy_unknown',
  '-copyts',
  '-start_at_zero',
  '-debug_ts',
  '-accurate_seek',
  '-noaccurate_seek',
  '-autorotate',
  '-noautorotate',
  '-vn',
  '-an',
  '-sn',
  '-dn',
]);

/**
 * Model `globalArgs`/`inputArgs` hold options and their values only: each token is an option
 * (`-name`) or the single value right after an option that takes one (any option not in
 * BOOLEAN_FLAGS). A positional token would become an extra input or output, and `-i` would add
 * an input.
 */
function checkOptionArgs(field: string, args: string[]): void {
  let valueAllowed = false;
  for (const a of args) {
    if (a === '-i') throw new RenderError(`${field} must not add an input (-i)`);
    if (a.startsWith('-') && a.length > 1) valueAllowed = !BOOLEAN_FLAGS.has(a);
    else if (valueAllowed) valueAllowed = false;
    else throw new RenderError(`${field} has a stray argument ${JSON.stringify(a)}`);
  }
}

/**
 * The ffmpeg argv (after the binary) that writes `model` from `input` to `output`. Throws a
 * RenderError for relative paths, a NUL byte in any argument, malformed model args, or a profile
 * that does not fit the encoder or pixel format.
 */
export function renderArgs(r: RenderInput): string[] {
  const { args, files } = renderEncodeArgs(r);
  return resolveArgs(args, files);
}

/**
 * `renderArgs` with each file as a placeholder (`{input:N}`, `{output}`; see placeholders.ts) and
 * the files they stand for. Throws a RenderError where `renderArgs` does, and for a model
 * argument that is itself a placeholder (it would be resolved to a file).
 */
export function renderEncodeArgs(r: RenderInput): RenderedArgs {
  const { model } = r;
  if (!isAbsolute(r.input)) throw new RenderError(`input path is not absolute: ${r.input}`);
  if (!isAbsolute(r.output)) throw new RenderError(`output path is not absolute: ${r.output}`);
  checkOptionArgs('globalArgs', model.globalArgs);
  checkOptionArgs('inputArgs', model.inputArgs);
  const all = kept(model);
  for (const s of all) {
    if (!containerCanHold(model.container, s)) {
      throw new RenderError(
        `${model.container} can't hold ${s.type} #${s.sourceIndex} (${s.codec}); drop it from the model`,
      );
    }
  }
  for (const s of all) {
    if (s.type !== 'video' || s.mode !== 'convert') continue;
    const problem = filterProblem(s.videoFilters);
    if (problem !== null) throw new RenderError(`video #${s.sourceIndex}: ${problem}`);
  }
  for (const s of all) {
    const problem = dolbyVisionProblem(s);
    if (problem !== null) throw new RenderError(problem);
  }
  const extras = model.extraInputs ?? [];
  extras.forEach((e, n) => {
    if (e.kind !== 'subtitle') {
      throw new RenderError(`extra input ${n + 1} has an unsupported kind: ${String(e.kind)}`);
    }
    if (!isAbsolute(e.path)) throw new RenderError(`extra input path is not absolute: ${e.path}`);
    if (!Object.hasOwn(SIDECAR_DEMUXERS, e.codec)) {
      throw new RenderError(`extra input ${n + 1} has an unsupported subtitle codec: ${e.codec}`);
    }
    const copy = r.extraInputFiles?.get(n + 1);
    if (copy === undefined) throw new RenderError(`extra input ${n + 1} needs its copied file`);
    if (!isAbsolute(copy)) throw new RenderError(`extra input copy is not absolute: ${copy}`);
  });
  for (const s of all) {
    if (isExtraStream(s) && extras[(s.input as number) - 1] === undefined) {
      throw new RenderError(
        `stream #${s.sourceIndex} reads extra input ${s.input}, which the model does not list`,
      );
    }
  }
  // Covers in mkv become attachments after every mapped stream (see outputOrder).
  const streams = all.filter((s) => !isMkvCover(model, s));
  const covers = all.filter((s) => isMkvCover(model, s));
  const frames = gpuFrames(model, streams, r);
  const shaders = shaderChains(streams, r);
  // A converted Dolby Vision stream is read from the file the pass before the encode leaves next
  // to the output, as stream 0 of an input after the extra inputs.
  const converted = dolbyVisionStreams(model);
  // Every file ffmpeg reads, in argv order: `{input:N}` stands for inputs[N].
  const inputs: string[] = [];
  const ref = (path: string): string => {
    inputs.push(path);
    return inputPlaceholder(inputs.length - 1);
  };
  const inputOf = (s: StreamPlan): string => {
    if (s.dolbyVision !== undefined) return `${extras.length + 1 + converted.indexOf(s)}:0`;
    return isExtraStream(s) ? `${s.input}:0` : `0:${s.sourceIndex}`;
  };
  const args = [
    '-nostdin',
    '-hide_banner',
    '-y',
    '-nostats',
    '-progress',
    'pipe:1',
    ...model.globalArgs,
    ...model.inputArgs,
    ...withVulkan(gpuDeviceArgs(model, streams, r.device, frames), shaders, frames),
    ...(r.seek === undefined
      ? []
      : ['-ss', r.seek.start.toFixed(3), '-t', r.seek.duration.toFixed(3)]),
    '-i',
    ref(r.input),
    // Every extra input is listed, used or not, so input numbers match `StreamPlan.input`.
    // Each is read from its private copy, with the demuxer named so the extension cannot decide.
    ...extras.flatMap((e, n) => [
      '-f',
      SIDECAR_DEMUXERS[e.codec] as string,
      '-i',
      ref(r.extraInputFiles?.get(n + 1) as string),
    ]),
    ...converted.flatMap((s) => ['-i', ref(dolbyVisionFile(r.output, s.sourceIndex))]),
    '-map_metadata',
    '0',
    '-map_chapters',
    '0',
    // An extra stream is stream 0 of its own input.
    ...streams.flatMap((s) => ['-map', inputOf(s)]),
    ...streams.flatMap((s, i) => [
      ...codecArgs(s, i, r.device, frames?.get(s), r.loudness, shaders?.chains.get(s)),
      ...metadataArgs(s, i),
    ]),
    ...coverArgs(covers, streams.length, r.coverFiles, ref),
    // ffmpeg's mp4 muxer writes the Dolby Vision configuration box (dvcC) only when asked to: the
    // box is not in the ISO standard. Without it a player sees plain HDR10.
    ...(converted.length > 0 && model.container === 'mp4' ? ['-strict', 'unofficial'] : []),
    '-f',
    model.container === 'mp4' ? 'mp4' : 'matroska',
    OUTPUT_PLACEHOLDER,
  ];
  const files: EncodeFiles = { inputs, output: r.output };
  // An argv string cannot carry NUL; spawn would fail late with an unclear error.
  const bad = [...args, ...inputs, r.output].find((a) => a.includes('\0'));
  if (bad !== undefined)
    throw new RenderError(`argument contains a NUL byte: ${JSON.stringify(bad)}`);
  // Each file has exactly one placeholder; any other one came from the model's own arguments.
  const placed = new Set([...inputs.map((_, n) => inputPlaceholder(n)), OUTPUT_PLACEHOLDER]);
  const seen = new Set<string>();
  for (const a of args) {
    if (!isPlaceholder(a)) continue;
    if (!placed.has(a) || seen.has(a)) {
      throw new RenderError(`an argument is a file placeholder: ${JSON.stringify(a)}`);
    }
    seen.add(a);
  }
  return { args, files };
}

const SAFE_ARG = /^[A-Za-z0-9_\-+=:,./@%]+$/;

/** A copy-pasteable POSIX shell command line for display and storage. */
export function renderCommandLine(ffmpegPath: string, args: string[]): string {
  return [ffmpegPath, ...args]
    .map((a) => (SAFE_ARG.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`))
    .join(' ');
}

export function outputExtension(container: 'mkv' | 'mp4'): '.mkv' | '.mp4' {
  return container === 'mp4' ? '.mp4' : '.mkv';
}
