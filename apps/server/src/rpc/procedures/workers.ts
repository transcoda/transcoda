import type { Worker, WorkerState } from '@transcoda/contract';
import { gpuLabel } from '../../capabilities/devices.ts';
import { listWorkers, liveLeaseCounts, type WorkerRow } from '../../db/repos/workers.ts';
import { os, requireHumanPermission } from '../middleware.ts';

/**
 * Remote workers (docs/workers.md): an admin's browser session only, like the rest of Settings.
 * Every API token is refused, and there is no MCP tool.
 */
const requireWorkersAdmin = requireHumanPermission(
  'settings:write',
  'Workers are managed in the UI',
);

/** A worker that called within this long is online: it calls at least every 10 s while it runs. */
export const WORKER_ONLINE_MS = 60_000;

/** The worker's state now (`WorkerStateSchema`). */
export function workerStateOf(w: WorkerRow, serverVersion: string, now: Date): WorkerState {
  if (!w.enabled) return 'disabled';
  if (w.lastSeenAt === null) return 'new';
  if (w.appVersion !== serverVersion) return 'needs-update';
  return now.getTime() - Date.parse(w.lastSeenAt) <= WORKER_ONLINE_MS ? 'online' : 'offline';
}

function workerOf(w: WorkerRow, serverVersion: string, now: Date, current: number): Worker {
  const caps = w.capabilities;
  return {
    id: w.id,
    name: w.name,
    state: workerStateOf(w, serverVersion, now),
    appVersion: w.appVersion,
    ffmpegVersion: w.ffmpegVersion,
    gpus: caps?.available ? (caps.gpus ?? []).map(gpuLabel) : [],
    encodeSlots: w.encodeSlots,
    maxSlots: w.maxSlots,
    cpuEncodes: w.cpuEncodes,
    lastSeenAt: w.lastSeenAt,
    createdAt: w.createdAt,
    currentJobs: current,
  };
}

export const list = os.workers.list.use(requireWorkersAdmin).handler(({ context }) => {
  const { db, version } = context.deps;
  const now = context.deps.now();
  const current = liveLeaseCounts(db);
  return {
    workers: listWorkers(db).map((w) => workerOf(w, version, now, current.get(w.id) ?? 0)),
    serverVersion: version,
  };
});
