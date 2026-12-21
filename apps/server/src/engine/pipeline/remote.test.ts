import type { Capabilities } from '@transcoda/contract';
import type { BuildModel, StreamPlan } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import type { EncodeSlot } from '../../capabilities/devices.ts';
import { modelFromProbe } from '../model/model.ts';
import { probeOf, withStream } from '../testing/builders.ts';
import { remotePlan } from './remote.ts';
import type { Prepared } from './types.ts';

const INTEL_GPU = {
  id: 'intel:0000:07:00.0',
  vendor: 'intel' as const,
  index: 0,
  name: 'Intel Arc A310',
  renderNode: '/dev/dri/renderD128',
  pci: '0000:07:00.0',
};
const WORKER_CAPS: Capabilities = {
  available: true,
  path: 'ffmpeg',
  version: '9.0.2',
  encoders: ['libx264', 'libx265', 'aac', 'libopus', 'hevc_qsv', 'h264_qsv', 'hevc_nvenc'],
  hwaccels: ['qsv', 'cuda'],
  filters: ['scale', 'loudnorm'],
  gpus: [{ id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'RTX 3060' }, INTEL_GPU],
};

const slotOn = (caps: Capabilities, gpu: 'intel' | 'cpu' = 'cpu'): EncodeSlot => ({
  id: gpu === 'intel' ? 'worker:k1/gpu:intel:0000:07:00.0' : 'worker:k1/encode',
  label: 'Attic',
  device: gpu === 'intel' ? { kind: 'qsv', renderNode: '/dev/dri/renderD128' } : null,
  gpuId: gpu === 'intel' ? 'k1/intel:0000:07:00.0' : null,
  worker: { id: 'k1', name: 'Attic', capabilities: caps, cpuEncodes: true, gpu: null },
});

const probe = probeOf([
  { type: 'video', codec: 'h264' },
  { type: 'audio', codec: 'eac3', language: 'eng', channels: 6 },
]);

function prepared(model: BuildModel, over: Partial<Prepared> = {}): Prepared {
  return {
    model,
    autoStreams: new Set([0]),
    sidecarsOnly: false,
    realPath: '/library/film.mkv',
    outputPath: '/transcode/j1/out.mkv',
    coverFiles: new Map(),
    extraInputFiles: new Map(),
    probe,
    ...over,
  } as Prepared;
}

const x265 = () =>
  withStream(modelFromProbe(probe), 0, { mode: 'convert', codec: 'hevc', encoder: 'libx265' });

const why = (p: Prepared, slot: EncodeSlot) => {
  const plan = remotePlan(p, slot);
  return 'why' in plan ? plan.why : null;
};

describe('remotePlan', () => {
  it('a software encode the worker can run: its argv, on the CPU', () => {
    const plan = remotePlan(prepared(x265()), slotOn(WORKER_CAPS));
    expect(plan).toMatchObject({ onGpu: false });
    expect('rendered' in plan && plan.rendered.args).toContain('libx265');
  });

  it('refuses an auto encode that cannot move to the slot GPU vendor', () => {
    // The worker has NVENC HEVC and QSV H.264, but no QSV HEVC: on its Intel slot the
    // stream would stay on NVENC, the GPU the slot does not hold.
    const caps = { ...WORKER_CAPS, encoders: ['aac', 'hevc_nvenc', 'h264_qsv'] };
    const model = withStream(modelFromProbe(probe), 0, {
      mode: 'convert',
      codec: 'hevc',
      encoder: 'hevc_nvenc',
      preset: 'p5',
    });
    expect(why(prepared(model, { fit: 'gpu' }), slotOn(caps, 'intel'))).toBe(
      'its ffmpeg cannot encode this on its intel GPU',
    );
  });

  it('refuses an audio encoder the worker lacks', () => {
    const model = withStream(x265(), 1, { mode: 'convert', codec: 'opus', encoder: 'libopus' });
    const caps = { ...WORKER_CAPS, encoders: ['libx265', 'aac'] };
    expect(why(prepared(model), slotOn(caps))).toBe('its ffmpeg has no libopus encoder');
    expect(why(prepared(model), slotOn(WORKER_CAPS))).toBeNull();
  });

  it('refuses normalized audio on a worker without loudnorm', () => {
    const model = x265();
    const audio = model.streams[1] as StreamPlan;
    model.streams[1] = {
      ...audio,
      mode: 'convert',
      codec: 'aac',
      encoder: 'aac',
      loudness: { integrated: -16, truePeak: -2, range: 11 },
    };
    expect(why(prepared(model), slotOn({ ...WORKER_CAPS, filters: ['scale'] }))).toBe(
      'its ffmpeg has no loudnorm filter',
    );
    expect(why(prepared(model), slotOn(WORKER_CAPS))).toBeNull();
  });

  it('refuses an argv the worker would not run: an mkv cover is attached from a file', () => {
    const withCover = probeOf([
      { type: 'video', codec: 'h264' },
      { type: 'video', codec: 'png', attachedPic: true },
    ]);
    const model = withStream(modelFromProbe(withCover), 0, {
      mode: 'convert',
      codec: 'hevc',
      encoder: 'libx265',
    });
    const p = prepared(model, {
      probe: withCover,
      coverFiles: new Map([[1, '/transcode/j1/cover-1.png']]),
    });
    expect(why(p, slotOn(WORKER_CAPS))).toBe(
      'the worker would refuse its arguments: -attach reads or writes a file',
    );
  });
});
