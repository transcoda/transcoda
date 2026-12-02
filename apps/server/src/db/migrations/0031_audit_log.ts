import type { Migration } from '../migrate.ts';

/**
 * The audit log (#480): who changed what, when and from where. Append-only from the app's side: a
 * trigger refuses every UPDATE, and rows are only ever deleted by the retention prune. The actor's
 * and target's names are copied in, so an entry still reads after the user, token or workflow is
 * gone (no foreign keys). `details` is a small JSON object that never holds a secret. Purely
 * additive.
 */
export const auditLog: Migration = {
  version: 31,
  name: '0031_audit_log',
  up(db) {
    db.exec(`
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_user_id TEXT,
  actor_name TEXT,
  token_id TEXT,
  token_name TEXT,
  via TEXT,
  ip TEXT,
  target_kind TEXT,
  target_id TEXT,
  target_name TEXT,
  details TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_at ON audit_log (at);
CREATE INDEX audit_log_action ON audit_log (action, id);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
`);
  },
};
