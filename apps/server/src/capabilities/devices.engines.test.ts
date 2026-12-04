// Intel GPUs with two video engines: counted from sysfs at startup, and given two encode slots.
import type { Capabilities } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import { pickSlot } from '../engine/queue/slots.ts';
import {
  encodeSlots,
  type Gpu,
  intelVideoEngines,
  probeDrmGpus,
  type SysFs,
  slotGpuLabel,
} from './devices.ts';

/** The engine directory i915 lists for a DG2 card with two video engines. */
const ARC_ENGINES = ['bcs0', 'ccs0', 'rcs0', 'vcs0', 'vcs1', 'vecs0', 'vecs1'];

/**
 * A fake /sys with one Intel render node (renderD128, card1); `engines` is card1's engine
 * directory (null: none, as under xe), `listDir: false` leaves the method out.
 */
function fakeFs(engines: string[] | null, opts: { listDir?: boolean } = {}): SysFs {
  const dirs: Record<string, string[]> = {
    '/sys/class/drm/renderD128/device/drm': ['card1', 'renderD128'],
    ...(engines ? { '/sys/class/drm/card1/engine': engines } : {}),
  };
  return {
    listRenderNodes: async () => ['renderD128'],
    readFile: async (path) => (path.endsWith('/vendor') ? '0x8086\n' : '0x56a6\n'),
    realpath: async () => '/sys/devices/pci0000:00/0000:00:01.0/0000:07:00.0',
    canOpen: async () => true,
    ...(opts.listDir === false
      ? {}
      : {
          listDir: async (path: string) => {
            const d = dirs[path];
            if (!d) throw new Error(`ENOENT ${path}`);
            return d;
          },
        }),
  };
}

describe('intelVideoEngines', () => {
  it('counts the vcs engines of the card behind the render node, not vecs', async () => {
    expect(await intelVideoEngines(fakeFs(ARC_ENGINES), 'renderD128')).toBe(2);
    expect(await intelVideoEngines(fakeFs(['rcs0', 'vcs0', 'vecs0']), 'renderD128')).toBe(1);
  });

  it('unknown without an engine directory (xe), without vcs entries or without listDir', async () => {
    expect(await intelVideoEngines(fakeFs(null), 'renderD128')).toBeUndefined();
    expect(await intelVideoEngines(fakeFs(['rcs0']), 'renderD128')).toBeUndefined();
    expect(
      await intelVideoEngines(fakeFs(ARC_ENGINES, { listDir: false }), 'renderD128'),
    ).toBeUndefined();
    expect(await intelVideoEngines(fakeFs(ARC_ENGINES), 'renderD129')).toBeUndefined();
  });

  it('probeDrmGpus records the count on the Intel GPU, and leaves it out when unknown', async () => {
    expect(await probeDrmGpus(fakeFs(ARC_ENGINES))).toEqual([
      {
        id: 'intel:0000:07:00.0',
        vendor: 'intel',
        index: 0,
        name: 'Intel Arc A310',
        renderNode: '/dev/dri/renderD128',
        pci: '0000:07:00.0',
        videoEngines: 2,
      },
    ]);
    const [unknown] = await probeDrmGpus(fakeFs(null));
    expect(unknown).toBeDefined();
    expect(unknown && 'videoEngines' in unknown).toBe(false);
  });
});

const rtx: Gpu = { id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'NVIDIA GeForce RTX 3060' };
const arc: Gpu = {
  id: 'intel:0000:07:00.0',
  vendor: 'intel',
  index: 0,
  name: 'Intel Arc A310',
  renderNode: '/dev/dri/renderD128',
  pci: '0000:07:00.0',
};
const arc2: Gpu = { ...arc, videoEngines: 2 };
const qsv = { kind: 'qsv', renderNode: '/dev/dri/renderD128' } as const;

const caps = (gpus: Gpu[], encoders = ['libx265', 'hevc_nvenc', 'hevc_qsv']): Capabilities => ({
  available: true,
  path: '/usr/bin/ffmpeg',
  version: '8.1',
  encoders,
  hwaccels: ['cuda', 'qsv'],
  filters: ['scale'],
  gpus,
});
const intelOnly = (gpus: Gpu[]) => caps(gpus, ['libx265', 'hevc_qsv']);

describe('encodeSlots with an Intel GPU of two video engines', () => {
  it('auto with NVIDIA too: two slots on the Intel GPU, same device and GPU, told apart', () => {
    expect(encodeSlots(caps([rtx, arc2]), { kind: 'auto' })).toEqual([
      {
        id: 'gpu:0',
        label: 'GPU 0 · NVIDIA GeForce RTX 3060',
        device: { kind: 'cuda', index: 0 },
        gpuId: 'nvidia:0',
      },
      {
        id: 'gpu:intel:0000:07:00.0',
        label: 'Intel Arc A310 · 07:00.0 (1)',
        device: qsv,
        gpuId: 'intel:0000:07:00.0',
      },
      {
        id: 'gpu:intel:0000:07:00.0#2',
        label: 'Intel Arc A310 · 07:00.0 (2)',
        device: qsv,
        gpuId: 'intel:0000:07:00.0',
      },
    ]);
  });

  it('the GPU order keeps both Intel slots together', () => {
    const ids = encodeSlots(caps([rtx, arc2]), { kind: 'auto' }, ['intel:0000:07:00.0']).map(
      (s) => s.id,
    );
    expect(ids).toEqual(['gpu:intel:0000:07:00.0', 'gpu:intel:0000:07:00.0#2', 'gpu:0']);
  });

  it('auto with the Intel GPU alone: two slots on it, not the one plain slot', () => {
    expect(encodeSlots(intelOnly([arc2]), { kind: 'auto' }).map((s) => [s.id, s.label])).toEqual([
      ['gpu:intel:0000:07:00.0', 'Intel Arc A310 · 07:00.0 (1)'],
      ['gpu:intel:0000:07:00.0#2', 'Intel Arc A310 · 07:00.0 (2)'],
    ]);
  });

  it('pinned to it: two slots on it', () => {
    const slots = encodeSlots(caps([rtx, arc2]), { kind: 'intel', pci: '0000:07:00.0' });
    expect(slots.map((s) => [s.id, s.device, s.gpuId])).toEqual([
      ['gpu:intel:0000:07:00.0', qsv, 'intel:0000:07:00.0'],
      ['gpu:intel:0000:07:00.0#2', qsv, 'intel:0000:07:00.0'],
    ]);
  });

  it('more engines still give two slots', () => {
    expect(encodeSlots(intelOnly([{ ...arc, videoEngines: 4 }]), { kind: 'auto' })).toHaveLength(2);
  });

  it('one engine or an unknown count: one slot, as before', () => {
    for (const g of [arc, { ...arc, videoEngines: 1 }]) {
      expect(encodeSlots(intelOnly([g]), { kind: 'auto' })).toEqual([
        { id: 'encode', label: 'Encode', device: qsv, gpuId: g.id },
      ]);
      expect(encodeSlots(caps([rtx, g]), { kind: 'auto' }).map((s) => s.label)).toEqual([
        'GPU 0 · NVIDIA GeForce RTX 3060',
        'Intel Arc A310 · 07:00.0',
      ]);
      expect(encodeSlots(caps([rtx, g]), { kind: 'intel', pci: '0000:07:00.0' })).toEqual([
        { id: 'encode', label: 'Encode', device: qsv, gpuId: g.id },
      ]);
    }
  });

  it('CPU only or pinned to NVIDIA: the one slot, whatever the Intel GPU has', () => {
    expect(encodeSlots(caps([rtx, arc2]), { kind: 'cpu' })).toHaveLength(1);
    expect(encodeSlots(caps([rtx, arc2]), { kind: 'nvidia', index: 0 })).toHaveLength(1);
  });

  it('"Encoded on" names the GPU without the slot number', () => {
    const c = caps([rtx, arc2]);
    expect(encodeSlots(c, { kind: 'auto' }).map((s) => slotGpuLabel(s, c))).toEqual([
      'GPU 0 · NVIDIA GeForce RTX 3060',
      'Intel Arc A310 · 07:00.0',
      'Intel Arc A310 · 07:00.0',
    ]);
  });

  it('a job that failed on the Intel GPU fits neither of its slots', () => {
    const all = encodeSlots(caps([rtx, arc2]), { kind: 'auto' });
    const [nvidia, intel1, intel2] = all;
    expect(pickSlot(all, all, 'gpu', ['intel:0000:07:00.0'])).toBe(nvidia);
    expect(
      pickSlot(
        [intel1, intel2].filter((s) => s !== undefined),
        all,
        'gpu',
        ['intel:0000:07:00.0'],
      ),
    ).toBeUndefined();
    expect(pickSlot(all, all, 'intel', ['intel:0000:07:00.0'])).toBeUndefined();
    expect(pickSlot(all, all, 'software')).toBe(intel2);
  });
});
