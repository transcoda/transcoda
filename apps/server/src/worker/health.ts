// A worker's health (docs/workers.md, "Health"): the time of its last successful call to the
// server, in a file in its scratch folder. `--worker-health` (the container's health check) reads
// it: healthy while that call is recent.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Healthy while the last successful call is younger than this (a lease request waits ≤ 25 s). */
export const HEALTHY_FOR_MS = 120_000;

export const healthFile = (scratch: string) => join(scratch, 'worker-health');

export function recordHealthy(scratch: string, at: Date): void {
  try {
    writeFileSync(healthFile(scratch), `${at.toISOString()}\n`);
  } catch {
    // The health check then reports unhealthy, which is the truth: scratch is not writable.
  }
}

/** 0 when the last successful call is recent, else 1. */
export function checkWorkerHealth(scratch: string, now: Date = new Date()): 0 | 1 {
  let at: number;
  try {
    at = Date.parse(readFileSync(healthFile(scratch), 'utf8').trim());
  } catch {
    return 1;
  }
  return Number.isFinite(at) && now.getTime() - at < HEALTHY_FOR_MS ? 0 : 1;
}
