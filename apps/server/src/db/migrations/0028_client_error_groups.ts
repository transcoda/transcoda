import type { Migration } from '../migrate.ts';

/**
 * The web UI error groups the error webhook has already announced (`TRANSCODA_ERROR_WEBHOOK_URL`),
 * so a restart does not open them again: the group key (a hash, docs/metrics.md), the counts and
 * the times only. No message or stack is stored. Empty unless the webhook is set. Purely additive.
 */
export const clientErrorGroups: Migration = {
  version: 28,
  name: '0028_client_error_groups',
  up(db) {
    db.exec(`
CREATE TABLE client_error_groups (
  group_key TEXT PRIMARY KEY,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  total_count INTEGER NOT NULL,
  unsent_count INTEGER NOT NULL,
  last_sent_at TEXT NOT NULL
);
`);
  },
};
