import { randomUUID } from 'node:crypto';
import type { Worker, WorkerState } from '@transcoda/contract';
import { gpuLabel } from '../../capabilities/devices.ts';
import {
  deleteWorker,
  findWorker,
  insertWorker,
  listWorkers,
  liveLeaseCounts,
  setWorkerEnabled,
  type WorkerRow,
} from '../../db/repos/workers.ts';
import { recordAudit } from '../audit.ts';
import type { ServerContext } from '../context.ts';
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

const target = (w: { id: string; name: string }) => ({ kind: 'worker', id: w.id, name: w.name });

function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/** A worker as the page lists it, read again after a change. */
function reread(context: ServerContext, id: string): Worker | null {
  const { db, version } = context.deps;
  const w = findWorker(db, id);
  return w ? workerOf(w, version, context.deps.now(), liveLeaseCounts(db).get(id) ?? 0) : null;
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

/**
 * A new worker and its token (scope `worker`, bound to the new row in the same transaction), owned
 * by the admin who adds it: the token works while that admin may still manage workers.
 */
export const add = os.workers.add.use(requireWorkersAdmin).handler(({ input, context, errors }) => {
  const { db, tokens } = context.deps;
  const id = randomUUID();
  const now = context.deps.now().toISOString();
  const userId = context.auth.user.id;
  const issued = (() => {
    try {
      return db.transaction(() => {
        const t = tokens.createForWorker(userId, input.name);
        insertWorker(db, {
          id,
          name: input.name,
          tokenId: t.id,
          createdAt: now,
          createdBy: userId,
        });
        return t;
      })();
    } catch (e) {
      if (isUniqueViolation(e)) throw errors.WORKER_NAME_TAKEN();
      throw e;
    }
  })();
  const worker = reread(context, id);
  if (!worker) throw new Error('added worker not found');
  recordAudit(context, 'worker.added', { target: target(worker) });
  return { worker, token: issued.token };
});

export const setEnabled = os.workers.setEnabled
  .use(requireWorkersAdmin)
  .handler(({ input, context, errors }) => {
    const changed = setWorkerEnabled(context.deps.db, input.id, input.enabled);
    const worker = reread(context, input.id);
    if (!worker) throw errors.NOT_FOUND();
    if (changed) {
      recordAudit(context, input.enabled ? 'worker.enabled' : 'worker.disabled', {
        target: target(worker),
      });
    }
    return worker;
  });

/** Revokes the worker's token and deletes it with its leases, in one transaction. */
export const remove = os.workers.remove
  .use(requireWorkersAdmin)
  .handler(({ input, context, errors }) => {
    const { db } = context.deps;
    const now = context.deps.now();
    const removed = db.transaction(() => deleteWorker(db, input.id, now))();
    if (!removed) throw errors.NOT_FOUND();
    recordAudit(context, 'worker.removed', { target: target(removed) });
    return { ok: true as const };
  });
