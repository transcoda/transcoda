// Which encode slot a job takes: its fit (any GPU, one vendor's, software) against the free slots.
import type { EncodeSlot } from '../../capabilities/devices.ts';
import { deviceVendor } from '../model/model.ts';

/**
 * The encode slots a job fits: any GPU (its encoders were auto-picked), one vendor's (a node named
 * that vendor's encoder), or any slot, preferring the last (software only).
 */
export type SlotFit = 'gpu' | 'nvidia' | 'intel' | 'software';

/**
 * The slot a job with `fit` takes from `free` (`all`: every slot, in GPU order), skipping the GPUs
 * in `failed`; undefined when none fits. A slot with no device fits everything. A vendor job takes
 * the first free slot of its vendor, or the first free slot when there is no slot of its vendor
 * at all (none when its vendor's slots all failed: it never moves to the other vendor). Remote
 * workers' slots come after this server's (docs/workers.md), so every rule takes a local slot
 * first: a software job takes the last free local slot, and a remote one only when none is free.
 */
export function pickSlot(
  free: EncodeSlot[],
  all: EncodeSlot[],
  fit: SlotFit,
  failed: readonly string[] = [],
): EncodeSlot | undefined {
  const usable = (s: EncodeSlot) => s.gpuId === null || !failed.includes(s.gpuId);
  const open = free.filter(usable);
  if (fit === 'gpu') return open[0];
  if (fit === 'software') return open.filter((s) => !s.worker).at(-1) ?? open.at(-1);
  const fits = (s: EncodeSlot) => s.device === null || deviceVendor(s.device) === fit;
  return all.some(fits) ? open.find(fits) : open[0];
}

/**
 * Which of `jobs` (in grant order) takes which of the `free` slots: each takes the slot
 * {@link pickSlot} gives it among the slots it runs on (a remote worker's only when its ffmpeg can
 * run the job), or is passed over when none fits. Also the scheduler's look-ahead rule. GPUs a job
 * failed on are skipped, unless no slot would ever take it then (the setting changed, a GPU is
 * gone): it runs anyway, and a second failure goes to software in place.
 */
export function placeJobs<T>(
  jobs: readonly T[],
  free: readonly EncodeSlot[],
  slots: readonly EncodeSlot[],
  of: (job: T) => { fit: SlotFit; failed: readonly string[]; runs(slot: EncodeSlot): boolean },
): { job: T; slot: EncodeSlot }[] {
  const left = [...free];
  const out: { job: T; slot: EncodeSlot }[] = [];
  for (const job of jobs) {
    if (left.length === 0) break;
    const { fit, failed, runs } = of(job);
    const mine = slots.filter((s) => runs(s));
    const strands = failed.length > 0 && pickSlot(mine, mine, fit, failed) === undefined;
    const slot = pickSlot(
      left.filter((s) => runs(s)),
      mine,
      fit,
      strands ? [] : failed,
    );
    if (!slot) continue;
    left.splice(left.indexOf(slot), 1);
    out.push({ job, slot });
  }
  return out;
}
