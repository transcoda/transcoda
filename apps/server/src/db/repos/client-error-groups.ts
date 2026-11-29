import type { Database } from '../open.ts';

/** A web UI error group the error webhook has announced (`http/client-errors/webhook.ts`). */
export interface ClientErrorGroupRow {
  key: string;
  firstSeenAt: string;
  lastSeenAt: string;
  /** Repeats reported since the group was opened, the first report's included. */
  totalCount: number;
  /** Repeats reported since the last event the webhook took. */
  unsentCount: number;
  /** When the webhook last took an event for this group. */
  lastSentAt: string;
}

interface DbGroup {
  group_key: string;
  first_seen_at: string;
  last_seen_at: string;
  total_count: number;
  unsent_count: number;
  last_sent_at: string;
}

const toGroup = (r: DbGroup): ClientErrorGroupRow => ({
  key: r.group_key,
  firstSeenAt: r.first_seen_at,
  lastSeenAt: r.last_seen_at,
  totalCount: r.total_count,
  unsentCount: r.unsent_count,
  lastSentAt: r.last_sent_at,
});

export function getClientErrorGroup(db: Database, key: string): ClientErrorGroupRow | null {
  const r = db.prepare('SELECT * FROM client_error_groups WHERE group_key = ?').get(key) as
    | DbGroup
    | undefined;
  return r === undefined ? null : toGroup(r);
}

/** A group whose `opened` event the webhook took. A key already there is left as it is. */
export function insertClientErrorGroup(db: Database, row: ClientErrorGroupRow): void {
  db.prepare(
    `INSERT INTO client_error_groups
       (group_key, first_seen_at, last_seen_at, total_count, unsent_count, last_sent_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (group_key) DO NOTHING`,
  ).run(row.key, row.firstSeenAt, row.lastSeenAt, row.totalCount, row.unsentCount, row.lastSentAt);
}

/** Adds `count` repeats seen at `at` to a group's totals. */
export function countClientErrorGroup(db: Database, key: string, count: number, at: string): void {
  db.prepare(
    `UPDATE client_error_groups
     SET total_count = total_count + ?, unsent_count = unsent_count + ?, last_seen_at = ?
     WHERE group_key = ?`,
  ).run(count, count, at, key);
}

/** The webhook took a `recurred` event carrying `sent` of the unsent repeats. */
export function markClientErrorGroupSent(
  db: Database,
  key: string,
  sent: number,
  at: string,
): void {
  db.prepare(
    `UPDATE client_error_groups
     SET unsent_count = MAX(unsent_count - ?, 0), last_sent_at = ?
     WHERE group_key = ?`,
  ).run(sent, at, key);
}
