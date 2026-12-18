import type {
  AuditActor,
  AuditActorOption,
  AuditDetailValue,
  AuditEntry,
  AuditTarget,
  AuditVia,
} from '@transcoda/contract';
import { type AuditAction, type AuditArea, isAuditAction } from '@transcoda/shared';
import type { Database } from '../open.ts';

/** An entry as it is written; `id` comes from the table. */
export interface AuditRecord {
  at: string;
  action: AuditAction;
  actor: AuditActor;
  via: AuditVia | null;
  ip: string | null;
  target: AuditTarget | null;
  details: Record<string, AuditDetailValue>;
}

interface DbEntry {
  id: number;
  at: string;
  action: string;
  actor_kind: string;
  actor_user_id: string | null;
  actor_name: string | null;
  token_id: string | null;
  token_name: string | null;
  via: string | null;
  ip: string | null;
  target_kind: string | null;
  target_id: string | null;
  target_name: string | null;
  details: string;
}

const ACTOR_KINDS = new Set<AuditActor['kind']>(['user', 'token', 'anonymous', 'system']);
const VIAS = new Set<AuditVia>(['session', 'api', 'mcp']);

function parseDetails(raw: string): Record<string, AuditDetailValue> {
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, AuditDetailValue>)
      : {};
  } catch {
    return {};
  }
}

/** A row as the API shows it; null for an action this build no longer knows (never shown). */
function toEntry(r: DbEntry): AuditEntry | null {
  if (!isAuditAction(r.action)) return null;
  const kind = ACTOR_KINDS.has(r.actor_kind as AuditActor['kind'])
    ? (r.actor_kind as AuditActor['kind'])
    : 'system';
  return {
    id: r.id,
    at: r.at,
    action: r.action,
    actor: {
      kind,
      userId: r.actor_user_id,
      name: r.actor_name,
      tokenId: r.token_id,
      tokenName: r.token_name,
    },
    via: r.via !== null && VIAS.has(r.via as AuditVia) ? (r.via as AuditVia) : null,
    ip: r.ip,
    target:
      r.target_kind === null ? null : { kind: r.target_kind, id: r.target_id, name: r.target_name },
    details: parseDetails(r.details),
  };
}

export function insertAuditEntry(db: Database, e: AuditRecord): number {
  const res = db
    .prepare(
      `INSERT INTO audit_log (at, action, actor_kind, actor_user_id, actor_name, token_id, token_name,
         via, ip, target_kind, target_id, target_name, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      e.at,
      e.action,
      e.actor.kind,
      e.actor.userId,
      e.actor.name,
      e.actor.tokenId,
      e.actor.tokenName,
      e.via,
      e.ip,
      e.target?.kind ?? null,
      e.target?.id ?? null,
      e.target?.name ?? null,
      JSON.stringify(e.details),
    );
  return Number(res.lastInsertRowid);
}

export interface AuditQuery {
  action?: AuditAction | undefined;
  area?: AuditArea | undefined;
  /** `user:<id>`, `token:<id>`, `anonymous` or `system`. */
  actor?: string | undefined;
  since?: string | undefined;
  until?: string | undefined;
  before?: number | undefined;
  limit: number;
}

/** The actor key of a row, as the filter names it. */
const ACTOR_KEY = `CASE actor_kind
  WHEN 'user' THEN 'user:' || COALESCE(actor_user_id, '')
  WHEN 'token' THEN 'token:' || COALESCE(token_id, '')
  ELSE actor_kind END`;

/** One page, newest first, and the cursor of the next one (null on the last page). */
export function listAuditEntries(
  db: Database,
  q: AuditQuery,
): { entries: AuditEntry[]; nextCursor: number | null } {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.action !== undefined) {
    where.push('action = ?');
    args.push(q.action);
  }
  if (q.area !== undefined) {
    where.push("action LIKE ? ESCAPE '\\'");
    args.push(`${q.area.replace(/[\\%_]/g, (c) => `\\${c}`)}.%`);
  }
  if (q.actor !== undefined) {
    where.push(`${ACTOR_KEY} = ?`);
    args.push(q.actor);
  }
  if (q.since !== undefined) {
    where.push('at >= ?');
    args.push(new Date(q.since).toISOString());
  }
  if (q.until !== undefined) {
    where.push('at < ?');
    args.push(new Date(q.until).toISOString());
  }
  if (q.before !== undefined) {
    where.push('id < ?');
    args.push(q.before);
  }
  const sql = `SELECT * FROM audit_log ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY id DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...args, q.limit + 1) as DbEntry[];
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  return {
    entries: page.map(toEntry).filter((e): e is AuditEntry => e !== null),
    nextCursor: rows.length > q.limit && last ? last.id : null,
  };
}

/** Everyone with a kept entry, most recent first, named as in their latest entry. */
export function listAuditActors(db: Database, limit = 200): AuditActorOption[] {
  // SQLite takes the bare columns from the row MAX(id) picked: the latest names.
  const rows = db
    .prepare(
      `SELECT ${ACTOR_KEY} AS actor_key, actor_kind, actor_name, token_name, MAX(id) AS last
       FROM audit_log GROUP BY actor_key ORDER BY last DESC LIMIT ?`,
    )
    .all(limit) as {
    actor_key: string;
    actor_kind: string;
    actor_name: string | null;
    token_name: string | null;
  }[];
  return rows.map((r) => {
    const kind = ACTOR_KINDS.has(r.actor_kind as AuditActor['kind'])
      ? (r.actor_kind as AuditActor['kind'])
      : 'system';
    const label =
      kind === 'token'
        ? (r.token_name ?? 'API token')
        : kind === 'user'
          ? (r.actor_name ?? 'Unknown user')
          : kind === 'anonymous'
            ? 'Not signed in'
            : 'Transcoda';
    return { key: r.actor_key, kind, label };
  });
}

/** Removes the entries from before `cutoff`; returns how many. */
export function pruneAuditEntries(db: Database, cutoff: Date): number {
  return db.prepare('DELETE FROM audit_log WHERE at < ?').run(cutoff.toISOString()).changes;
}
