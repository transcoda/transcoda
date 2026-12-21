// The encode slots remote workers add to the encode lane (docs/workers.md, "How jobs reach a
// worker"): an online, enabled worker on the server's version offers its slots after this
// server's own. Each slot names the worker, and its GPU id carries the worker's id
// (`<worker>/nvidia:0`), so the scheduler's `pickSlot` and a job's failed GPUs work unchanged.
import type { WorkerState } from '@transcoda/contract';
import {
  type EncodeSlot,
  encodeSlots,
  gpuLabel,
  type SlotWorker,
  usableGpus,
} from '../../capabilities/devices.ts';
import type { WorkerRow } from '../../db/repos/workers.ts';

/** A worker that called within this long is online: it calls at least every 25 s while it runs. */
export const WORKER_ONLINE_MS = 60_000;

/** The worker's state now (`WorkerStateSchema`). */
export function workerStateOf(w: WorkerRow, serverVersion: string, now: Date): WorkerState {
  if (!w.enabled) return 'disabled';
  if (w.lastSeenAt === null) return 'new';
  if (w.appVersion !== serverVersion) return 'needs-update';
  return now.getTime() - Date.parse(w.lastSeenAt) <= WORKER_ONLINE_MS ? 'online' : 'offline';
}

/**
 * A worker's own slots, as this server would make them on its hardware: one per GPU it encodes
 * on (an Intel GPU with two video engines gets two), a single GPU taken by name so a failure on
 * it is told apart, else one slot without a GPU (its CPU, or ffmpeg's default device).
 */
function baseSlots(caps: WorkerRow['capabilities'] & {}): EncodeSlot[] {
  const gpus = usableGpus(caps);
  const only = gpus[0];
  if (gpus.length !== 1 || only === undefined) return encodeSlots(caps, { kind: 'auto' });
  return encodeSlots(
    caps,
    only.vendor === 'nvidia'
      ? { kind: 'nvidia', index: only.index }
      : { kind: 'intel', pci: only.pci ?? '' },
  );
}

/**
 * The slots one worker offers: as many as it runs at once (its own count, lowered by the admin's
 * limit), taken in turn from its GPUs' slots. Without CPU encodes, a worker with no GPU offers
 * none. Ids are `worker:<id>/<slot>`, then `@2`, `@3` for further rounds over the same GPUs (not
 * `#`: an Intel GPU's second engine already ends in `#2`).
 */
export function workerSlots(w: WorkerRow): EncodeSlot[] {
  const caps = w.capabilities;
  if (!caps?.available) return [];
  const count = Math.min(w.encodeSlots ?? 0, w.maxSlots ?? Number.POSITIVE_INFINITY);
  const base = baseSlots(caps).filter((s) => w.cpuEncodes || s.gpuId !== null);
  if (count <= 0 || base.length === 0) return [];
  const gpus = caps.gpus ?? [];
  return Array.from({ length: count }, (_, i): EncodeSlot => {
    const b = base[i % base.length] as EncodeSlot;
    const round = Math.floor(i / base.length);
    const gpu = b.gpuId === null ? undefined : gpus.find((g) => g.id === b.gpuId);
    const gpuName =
      b.gpuId === null
        ? null
        : gpu
          ? gpuLabel(gpu)
          : b.device?.kind === 'cuda'
            ? `GPU ${b.device.index}`
            : b.label;
    const worker: SlotWorker = {
      id: w.id,
      name: w.name,
      capabilities: caps,
      cpuEncodes: w.cpuEncodes,
      gpu: gpuName,
    };
    const shown =
      gpuName === null ? w.name : `${w.name} · ${b.label === 'Encode' ? gpuName : b.label}`;
    return {
      id: `worker:${w.id}/${b.id}${round > 0 ? `@${round + 1}` : ''}`,
      label: count > base.length ? `${shown} (${i + 1})` : shown,
      device: b.device,
      gpuId: b.gpuId === null ? null : `${w.id}/${b.gpuId}`,
      worker,
    };
  });
}

/** Every online worker's slots, in the workers' order (by name). */
export function remoteSlots(
  workers: readonly WorkerRow[],
  version: string,
  now: Date,
): EncodeSlot[] {
  return workers
    .filter((w) => workerStateOf(w, version, now) === 'online')
    .flatMap((w) => workerSlots(w));
}
