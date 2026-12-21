import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkWorkerHealth, HEALTHY_FOR_MS, healthFile, recordHealthy } from './health.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'worker-health-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('worker health', () => {
  it('is healthy only while the last successful call is recent', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    expect(checkWorkerHealth(dir, at)).toBe(1);
    recordHealthy(dir, at);
    expect(checkWorkerHealth(dir, new Date(at.getTime() + HEALTHY_FOR_MS - 1))).toBe(0);
    expect(checkWorkerHealth(dir, new Date(at.getTime() + HEALTHY_FOR_MS))).toBe(1);
    await writeFile(healthFile(dir), 'garbage');
    expect(checkWorkerHealth(dir, at)).toBe(1);
  });
});
