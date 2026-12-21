import type { Migration } from '../migrate.ts';

/**
 * Remote workers (#239): machines that run a job's encode for the server, which stays the only
 * one to read and write the library (docs/workers.md).
 *
 * `workers`: one row per worker an admin added. `token_id` is its API token, the only one with the
 * `worker` scope and bound to this row; removing the worker revokes it. `enabled` 0: the worker
 * gets no jobs. `max_slots` (null: what the worker offers) and `cpu_encodes` are the admin's
 * limits. What the worker said at its last hello: `app_version`, `ffmpeg_version`,
 * `capabilities` (JSON, the same shape the server probes for itself), `encode_slots`, and
 * `last_seen_at`, the time of its last call.
 *
 * `worker_leases`: a job's encode handed to a worker. The id is also the fencing token: a call
 * with a lease that is no longer `live` is refused. `attempt` is the job's attempt it belongs to,
 * `slot` the slot it runs on. A job has at most one live lease. `lost`: the worker stopped
 * answering or the server restarted under it; those count toward the job's own cap of lost
 * workers, apart from its attempts.
 *
 * `jobs.worker_id`: the worker that ran (or runs) the job's encode; null for this server.
 */
export const workers: Migration = {
  version: 38,
  name: '0038_workers',
  up(db) {
    db.exec(`
CREATE TABLE workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  token_id TEXT UNIQUE REFERENCES api_tokens(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  max_slots INTEGER CHECK (max_slots IS NULL OR max_slots >= 0),
  cpu_encodes INTEGER NOT NULL DEFAULT 1 CHECK (cpu_encodes IN (0, 1)),
  app_version TEXT,
  ffmpeg_version TEXT,
  capabilities TEXT,
  encode_slots INTEGER CHECK (encode_slots IS NULL OR encode_slots >= 0),
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE worker_leases (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  slot TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('live', 'uploaded', 'released', 'lost', 'cancelled')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX worker_leases_worker_id ON worker_leases (worker_id);
CREATE INDEX worker_leases_job_id ON worker_leases (job_id);
CREATE UNIQUE INDEX worker_leases_one_live ON worker_leases (job_id) WHERE state = 'live';

ALTER TABLE jobs ADD COLUMN worker_id TEXT REFERENCES workers(id) ON DELETE SET NULL;
CREATE INDEX jobs_worker_id ON jobs (worker_id);
`);
  },
};
