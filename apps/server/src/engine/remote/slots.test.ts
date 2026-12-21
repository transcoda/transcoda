import type { Capabilities } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import { slotGpuLabel } from '../../capabilities/devices.ts';
import type { WorkerRow } from '../../db/repos/workers.ts';
import { remoteSlots, WORKER_ONLINE_MS, workerSlots, workerStateOf } from './slots.ts';

const NOW = new Date('2026-01-01T12:00:00.000Z');
const CPU: Capabilities = {
  available: true,
  path: 'ffmpeg',
  version: '9.0.2',
  encoders: ['libx264', 'libx265', 'aac'],
  hwaccels: [],
  filters: [],
};
const NVIDIA: Capabilities = {
  ...CPU,
  encoders: [...CPU.encoders, 'hevc_nvenc', 'h264_nvenc'],
  hwaccels: ['cuda'],
  gpus: [{ id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'NVIDIA GeForce RTX 3060' }],
};
const TWO_NVIDIA: Capabilities = {
  ...NVIDIA,
  gpus: [
    { id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'NVIDIA GeForce RTX 3060' },
    { id: 'nvidia:1', vendor: 'nvidia', index: 1, name: 'NVIDIA GeForce RTX 3060' },
  ],
};
const INTEL_TWO_ENGINES: Capabilities = {
  ...CPU,
  encoders: [...CPU.encoders, 'hevc_qsv', 'h264_qsv'],
  hwaccels: ['qsv'],
  gpus: [
    {
      id: 'intel:0000:07:00.0',
      vendor: 'intel',
      index: 0,
      name: 'Intel Arc A310',
      renderNode: '/dev/dri/renderD128',
      pci: '0000:07:00.0',
      videoEngines: 2,
    },
  ],
};
const row = (over: Partial<WorkerRow> = {}): WorkerRow => ({
  id: 'k1',
  name: 'Attic',
  tokenId: 't1',
  enabled: true,
  maxSlots: null,
  cpuEncodes: true,
  appVersion: '1.0.0',
  ffmpegVersion: '9.0.2',
  capabilities: CPU,
  encodeSlots: 1,
  lastSeenAt: NOW.toISOString(),
  createdAt: NOW.toISOString(),
  createdBy: null,
  ...over,
});
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const brief = (w: WorkerRow) =>
  workerSlots(w).map((s) => ({ id: s.id, label: s.label, gpuId: s.gpuId, device: s.device }));

describe('workerStateOf', () => {
  it('disabled first, then new, needs update, online for a minute, then offline', () => {
    expect(workerStateOf(row({ enabled: false, lastSeenAt: null }), '1.0.0', NOW)).toBe('disabled');
    expect(workerStateOf(row({ lastSeenAt: null, appVersion: null }), '1.0.0', NOW)).toBe('new');
    expect(workerStateOf(row({ appVersion: '0.9.0' }), '1.0.0', NOW)).toBe('needs-update');
    expect(workerStateOf(row({ lastSeenAt: ago(WORKER_ONLINE_MS) }), '1.0.0', NOW)).toBe('online');
    expect(workerStateOf(row({ lastSeenAt: ago(WORKER_ONLINE_MS + 1) }), '1.0.0', NOW)).toBe(
      'offline',
    );
  });
});

describe('workerSlots', () => {
  it('a CPU worker: one slot without a GPU, named after the worker', () => {
    expect(brief(row())).toEqual([
      { id: 'worker:k1/encode', label: 'Attic', gpuId: null, device: null },
    ]);
  });

  it('as many slots as it runs at once, lowered by the admin limit', () => {
    expect(brief(row({ encodeSlots: 2 })).map((s) => [s.id, s.label])).toEqual([
      ['worker:k1/encode', 'Attic (1)'],
      ['worker:k1/encode@2', 'Attic (2)'],
    ]);
    expect(workerSlots(row({ encodeSlots: 3, maxSlots: 1 }))).toHaveLength(1);
    expect(workerSlots(row({ encodeSlots: 3, maxSlots: 0 }))).toEqual([]);
    expect(workerSlots(row({ encodeSlots: 0 }))).toEqual([]);
  });

  it('one NVIDIA GPU is taken by name: its GPU id carries the worker', () => {
    const [slot] = workerSlots(row({ capabilities: NVIDIA }));
    expect(slot).toMatchObject({
      id: 'worker:k1/encode',
      label: 'Attic · GPU 0 · NVIDIA GeForce RTX 3060',
      device: { kind: 'cuda', index: 0 },
      gpuId: 'k1/nvidia:0',
      worker: { id: 'k1', name: 'Attic', gpu: 'GPU 0 · NVIDIA GeForce RTX 3060' },
    });
    expect(slotGpuLabel(slot as never, CPU)).toBe('Attic · GPU 0 · NVIDIA GeForce RTX 3060');
  });

  it('two GPUs: a slot each, in turn', () => {
    expect(brief(row({ capabilities: TWO_NVIDIA, encodeSlots: 2 }))).toEqual([
      {
        id: 'worker:k1/gpu:0',
        label: 'Attic · GPU 0 · NVIDIA GeForce RTX 3060',
        gpuId: 'k1/nvidia:0',
        device: { kind: 'cuda', index: 0 },
      },
      {
        id: 'worker:k1/gpu:1',
        label: 'Attic · GPU 1 · NVIDIA GeForce RTX 3060',
        gpuId: 'k1/nvidia:1',
        device: { kind: 'cuda', index: 1 },
      },
    ]);
  });

  it("more slots than an Intel GPU has engines: every id differs from its engines' ids", () => {
    const ids = workerSlots(row({ capabilities: INTEL_TWO_ENGINES, encodeSlots: 3 })).map(
      (s) => s.id,
    );
    expect(ids).toEqual([
      'worker:k1/gpu:intel:0000:07:00.0',
      'worker:k1/gpu:intel:0000:07:00.0#2',
      'worker:k1/gpu:intel:0000:07:00.0@2',
    ]);
  });

  it('without CPU encodes, a worker with no GPU offers nothing; one with a GPU keeps it', () => {
    expect(workerSlots(row({ cpuEncodes: false }))).toEqual([]);
    expect(workerSlots(row({ cpuEncodes: false, capabilities: NVIDIA }))).toHaveLength(1);
  });

  it('nothing before a readable probe', () => {
    expect(workerSlots(row({ capabilities: null }))).toEqual([]);
    expect(
      workerSlots(row({ capabilities: { available: false, path: 'ffmpeg', error: 'gone' } })),
    ).toEqual([]);
  });
});

describe('remoteSlots', () => {
  it('only online workers on the server version offer slots', () => {
    const workers = [
      row({ id: 'a', name: 'A' }),
      row({ id: 'b', name: 'B', enabled: false }),
      row({ id: 'c', name: 'C', appVersion: '0.9.0' }),
      row({ id: 'd', name: 'D', lastSeenAt: ago(WORKER_ONLINE_MS + 1) }),
      row({ id: 'e', name: 'E', lastSeenAt: null }),
    ];
    expect(remoteSlots(workers, '1.0.0', NOW).map((s) => s.id)).toEqual(['worker:a/encode']);
  });
});
