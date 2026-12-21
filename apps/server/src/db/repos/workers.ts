// Remote workers and their leases (migration 0038_workers.ts; docs/workers.md).
import { type Capabilities, FfmpegCapabilitiesSchema } from '@transcoda/contract';
import type { Database } from '../open.ts';

export interface WorkerRow {
  id: string;
  name: string;
  /** Its API token (scope `worker`); null once the token is gone. */
  tokenId: string | null;
  enabled: boolean;
  maxSlots: number | null;
  cpuEncodes: boolean;
  appVersion: string | null;
  ffmpegVersion: string | null;
  /** What it probed at its last hello; null before one, or when the stored value does not parse. */
  capabilities: Capabilities | null;
  encodeSlots: number | null;
  lastSeenAt: string | null;
  createdAt: string;
  createdBy: string | null;
}

interface RawWorker {
  id: string;
  name: string;
  token_id: string | null;
  enabled: number;
  max_slots: number | null;
  cpu_encodes: number;
  app_version: string | null;
  ffmpeg_version: string | null;
  capabilities: string | null;
  encode_slots: number | null;
  last_seen_at: string | null;
  created_at: string;
  created_by: string | null;
}

/** The stored probe, checked: a worker's words are outside data. */
function capabilitiesOf(json: string | null): Capabilities | null {
  if (json === null) return null;
  try {
    const parsed = FfmpegCapabilitiesSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const fromRaw = (r: RawWorker): WorkerRow => ({
  id: r.id,
  name: r.name,
  tokenId: r.token_id,
  enabled: r.enabled === 1,
  maxSlots: r.max_slots,
  cpuEncodes: r.cpu_encodes === 1,
  appVersion: r.app_version,
  ffmpegVersion: r.ffmpeg_version,
  capabilities: capabilitiesOf(r.capabilities),
  encodeSlots: r.encode_slots,
  lastSeenAt: r.last_seen_at,
  createdAt: r.created_at,
  createdBy: r.created_by,
});

/** A new worker as an admin adds it: enabled, CPU encodes on, no limit, nothing heard yet. */
export function insertWorker(
  db: Database,
  w: { id: string; name: string; tokenId: string; createdAt: string; createdBy: string | null },
): void {
  db.prepare(
    `INSERT INTO workers (id, name, token_id, created_at, created_by) VALUES (?, ?, ?, ?, ?)`,
  ).run(w.id, w.name, w.tokenId, w.createdAt, w.createdBy);
}

/** Every worker, by name. */
export function listWorkers(db: Database): WorkerRow[] {
  return (
    db.prepare('SELECT * FROM workers ORDER BY name COLLATE NOCASE, id').all() as RawWorker[]
  ).map(fromRaw);
}

/** The worker a token is bound to; null for any other token. */
export function findWorkerByTokenId(db: Database, tokenId: string): WorkerRow | null {
  const r = db.prepare('SELECT * FROM workers WHERE token_id = ?').get(tokenId) as
    | RawWorker
    | undefined;
  return r ? fromRaw(r) : null;
}

/**
 * What a worker said at its hello (docs/workers.md): its version, ffmpeg, probed capabilities
 * (stored as JSON, checked again when read) and encode slots; also counts as a call.
 */
export function recordWorkerHello(
  db: Database,
  id: string,
  hello: {
    appVersion: string;
    ffmpegVersion: string | null;
    capabilities: Capabilities;
    encodeSlots: number;
    at: string;
  },
): void {
  db.prepare(
    `UPDATE workers SET app_version = ?, ffmpeg_version = ?, capabilities = ?, encode_slots = ?, last_seen_at = ? WHERE id = ?`,
  ).run(
    hello.appVersion,
    hello.ffmpegVersion,
    JSON.stringify(hello.capabilities),
    hello.encodeSlots,
    hello.at,
    id,
  );
}

/** The time of a worker's latest call. */
export function touchWorker(db: Database, id: string, at: string): void {
  db.prepare('UPDATE workers SET last_seen_at = ? WHERE id = ?').run(at, id);
}

/** Worker id → its live leases (the jobs it is encoding now); a worker with none is absent. */
export function liveLeaseCounts(db: Database): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT worker_id, COUNT(*) AS n FROM worker_leases WHERE state = 'live' GROUP BY worker_id`,
    )
    .all() as { worker_id: string; n: number }[];
  return new Map(rows.map((r) => [r.worker_id, r.n]));
}
