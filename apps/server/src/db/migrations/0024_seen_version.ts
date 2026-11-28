import type { Migration } from '../migrate.ts';

/**
 * The newest release whose notes each person has seen (the "What's new" entry after an update).
 * Null means never looked: the first look records the running version and shows nothing, so a new
 * install or a new account starts without a backlog. Accounts that exist when this runs were made
 * on 0.9.x or earlier, the last release without this column, so they start at 0.9.0 and see what
 * the next release brings.
 */
export const seenVersion: Migration = {
  version: 24,
  name: '0024_seen_version',
  up(db) {
    db.exec(`
ALTER TABLE users ADD COLUMN seen_version TEXT;
UPDATE users SET seen_version = '0.9.0';
`);
  },
};
