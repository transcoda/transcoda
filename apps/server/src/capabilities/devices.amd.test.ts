// AMD GPUs: detected from their render nodes, pinned through "Encoding device", encoded with VA-API
// (which auto never picks).
import type { Capabilities } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import { deviceVendor, resolveEncoder } from '../engine/model/model.ts';
import {
  devicePlan,
  effectiveCapabilities,
  encodeSlots,
  type Gpu,
  parseEncodeDevice,
  slotGpuLabel,
  usableGpus,
} from './devices.ts';

const rx: Gpu = {
  id: 'amd:0000:0c:00.0',
  vendor: 'amd',
  index: 0,
  name: 'AMD GPU 73bf',
  renderNode: '/dev/dri/renderD129',
  pci: '0000:0c:00.0',
};
const rx2: Gpu = {
  ...rx,
  id: 'amd:0000:0d:00.0',
  index: 1,
  renderNode: '/dev/dri/renderD130',
  pci: '0000:0d:00.0',
};
const rtx: Gpu = { id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'NVIDIA GeForce RTX 3060' };

const caps = (gpus: Gpu[], encoders?: string[]): Capabilities => ({
  available: true,
  path: '/usr/bin/ffmpeg',
  version: '8.1',
  encoders: encoders ?? [
    'libx265',
    'libx264',
    'hevc_nvenc',
    'hevc_vaapi',
    'h264_vaapi',
    'av1_vaapi',
    'aac',
  ],
  hwaccels: ['cuda', 'vaapi'],
  filters: ['scale'],
  gpus,
});

describe('AMD GPUs (VA-API)', () => {
  it('pinned: rendered on its render node; only the VA-API encoders and hwaccel remain', () => {
    const d = parseEncodeDevice('amd:0000:0c:00.0');
    expect(devicePlan(caps([rtx, rx]), d)).toEqual({
      device: { kind: 'vaapi', renderNode: '/dev/dri/renderD129' },
      missing: false,
    });
    const e = effectiveCapabilities(caps([rtx, rx]), d);
    expect(e.available && e.encoders).toEqual([
      'libx265',
      'libx264',
      'hevc_vaapi',
      'h264_vaapi',
      'av1_vaapi',
      'aac',
    ]);
    expect(e.available && e.hwaccels).toEqual(['vaapi']);
  });

  it('pinned, auto still encodes in software: VA-API stays opt-in, a node names it', () => {
    const e = effectiveCapabilities(caps([rx]), parseEncodeDevice('amd:0000:0c:00.0'));
    if (!e.available) throw new Error('unavailable');
    expect(resolveEncoder('hevc', 'auto', e)).toBe('libx265');
    expect(resolveEncoder('hevc', 'hevc_vaapi', e)).toBe('hevc_vaapi');
  });

  it('pinned to a gone AMD GPU: CPU only', () => {
    const d = parseEncodeDevice('amd:0000:0e:00.0');
    expect(devicePlan(caps([rx]), d)).toEqual({ device: null, missing: true });
    const e = effectiveCapabilities(caps([rx]), d);
    expect(e.available && e.encoders).toEqual(['libx265', 'libx264', 'aac']);
  });

  it('pinned: one slot on the AMD GPU, named after it', () => {
    const c = caps([rx, rx2]);
    const slots = encodeSlots(c, parseEncodeDevice('amd:0000:0d:00.0'));
    expect(slots).toEqual([
      {
        id: 'encode',
        label: 'Encode',
        device: { kind: 'vaapi', renderNode: '/dev/dri/renderD130' },
        gpuId: 'amd:0000:0d:00.0',
      },
    ]);
    expect(slotGpuLabel(slots[0] as (typeof slots)[0], c)).toBe('AMD GPU 73bf · 0d:00.0');
  });

  it('auto: never a GPU auto encodes on, but the plain slot opens the first AMD node when nothing else is there', () => {
    const amdOnly = ['libx265', 'hevc_vaapi', 'aac'];
    expect(usableGpus(caps([rx], amdOnly))).toEqual([]);
    expect(usableGpus(caps([rx], [...amdOnly, 'hevc_qsv']))).toEqual([]);
    expect(encodeSlots(caps([rx, rx2], amdOnly), { kind: 'auto' })).toEqual([
      {
        id: 'encode',
        label: 'Encode',
        device: { kind: 'vaapi', renderNode: '/dev/dri/renderD129' },
        gpuId: 'amd:0000:0c:00.0',
      },
    ]);
  });

  it('auto with an NVIDIA GPU, or no VA-API encoder in ffmpeg: the slot of before', () => {
    expect(encodeSlots(caps([rtx, rx]), { kind: 'auto' })).toEqual([
      { id: 'encode', label: 'Encode', device: null, gpuId: null },
    ]);
    expect(encodeSlots(caps([rx], ['libx265']), { kind: 'auto' })).toEqual([
      { id: 'encode', label: 'Encode', device: null, gpuId: null },
    ]);
  });

  it('deviceVendor: a VA-API device is AMD', () => {
    expect(deviceVendor({ kind: 'vaapi', renderNode: '/dev/dri/renderD129' })).toBe('amd');
  });
});
