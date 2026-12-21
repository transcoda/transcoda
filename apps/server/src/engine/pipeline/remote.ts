// A job's encode on a remote worker's slot (docs/workers.md, "How jobs reach a worker"): the plan
// as the worker's ffmpeg runs it. Build planned for this server; at execute the argv is rendered
// again for the worker, as for a GPU slot here: auto's encoders move to the slot GPU's vendor
// (retarget), and the render takes the worker's filters and its Vulkan devices for a shader
// upscale. The scheduler
// asks the same question before it grants the slot, so a job only goes where it can run.
import type { BuildModel } from '@transcoda/sdk';
import { type EncodeSlot, isHardwareEncoder, type SlotWorker } from '../../capabilities/devices.ts';
import { shaderSetup } from '../../capabilities/vulkan.ts';
import { DEFAULT_SHADERS_DIR } from '../../platform/config.ts';
import {
  awaitsQualitySearch,
  deviceVendor,
  encoderUsable,
  kept,
  RenderError,
  type RenderedArgs,
  renderEncoders,
  retarget,
} from '../model/model.ts';
import { ArgvRefused, workerArgv } from '../remote/argv.ts';
import { encodeArgsOf, type Prepared, type RemoteRender, renderInputOf } from './types.ts';

/** The plan, its argv and what it was rendered with, for one remote slot. */
export interface RemotePlan {
  model: BuildModel;
  rendered: RenderedArgs;
  render: RemoteRender;
  /** It encodes video on the slot's GPU (not on the worker's CPU). */
  onGpu: boolean;
}

/** What a worker renders with. Its shaders are the image's own: a worker reads no shaders setting. */
export function remoteRenderOf(worker: SlotWorker): RemoteRender | null {
  const caps = worker.capabilities;
  if (!caps.available) return null;
  return {
    filters: caps.filters,
    encoders: caps.encoders.filter((e) => encoderUsable(e, caps)),
    shaders: shaderSetup(caps, DEFAULT_SHADERS_DIR),
  };
}

const videoEncodes = (model: BuildModel) =>
  kept(model).filter((s) => s.type === 'video' && s.mode === 'convert');

/**
 * The plan for `slot` (a remote worker's), or why that worker cannot run this job:
 * - only subtitle files to write (nothing to encode), or a VMAF quality search still to run (its
 *   sample encodes run here, on this server's encoders): this server keeps it;
 * - auto's encoders cannot move to the slot GPU's vendor there, or an encoder (video, audio or
 *   subtitle) or the loudnorm filter the worker's ffmpeg lacks;
 * - a job planned for a GPU on a slot without one (it never moves to a worker's CPU), or a
 *   software encode on a worker that takes no CPU encodes;
 * - a render that fails there (a shader upscale where libplacebo does not run on that GPU), or an
 *   argv the worker refuses to run (an option that reads a file of its own, such as `-attach`
 *   for a Matroska cover: engine/remote/argv.ts).
 */
export function remotePlan(p: Prepared, slot: EncodeSlot): RemotePlan | { why: string } {
  const worker = slot.worker;
  const render = worker ? remoteRenderOf(worker) : null;
  if (!worker || !render) return { why: 'the worker has no ffmpeg probe' };
  if (p.sidecarsOnly) return { why: 'it only writes subtitle files' };
  if (kept(p.model).some((s) => awaitsQualitySearch(s))) {
    return { why: 'its VMAF quality search encodes samples on the server' };
  }
  const vendor = deviceVendor(slot.device);
  let model = p.model;
  if (vendor === 'nvidia' || vendor === 'intel') {
    const moved = retarget(model, p.autoStreams, vendor, render.encoders);
    // The encoder stays the other vendor's: it would run on a GPU the slot does not hold.
    if (moved === null) return { why: `its ffmpeg cannot encode this on its ${vendor} GPU` };
    model = moved;
  }
  const lacking = [...renderEncoders(model)].find((e) => !render.encoders.includes(e));
  if (lacking !== undefined) return { why: `its ffmpeg has no ${lacking} encoder` };
  const normalizes = kept(model).some(
    (s) => s.type === 'audio' && s.mode === 'convert' && s.loudness !== undefined,
  );
  if (normalizes && !render.filters.includes('loudnorm')) {
    return { why: 'its ffmpeg has no loudnorm filter' };
  }
  const onGpu = videoEncodes(model).some((s) => isHardwareEncoder(s.encoder ?? ''));
  if (onGpu && slot.gpuId === null) return { why: 'it has no GPU for this encode' };
  // A job planned for a GPU here stays on a GPU: it never moves to a worker's CPU.
  if (!onGpu && videoEncodes(p.model).some((s) => isHardwareEncoder(s.encoder ?? ''))) {
    return { why: 'it was planned for a GPU' };
  }
  if (!onGpu && !worker.cpuEncodes) return { why: 'it takes no CPU encodes' };
  let rendered: RenderedArgs;
  try {
    rendered = encodeArgsOf({
      ...renderInputOf({ ...p, remote: render }),
      model,
      ...(slot.device ? { device: slot.device } : {}),
    });
  } catch (err) {
    if (err instanceof RenderError) return { why: err.message };
    throw err;
  }
  try {
    workerArgv(
      rendered.args,
      rendered.files.inputs.map((_, i) => `input-${i}`),
      'output',
    );
  } catch (err) {
    if (err instanceof ArgvRefused)
      return { why: `the worker would refuse its arguments: ${err.message}` };
    throw err;
  }
  return { model, rendered, render, onGpu };
}
