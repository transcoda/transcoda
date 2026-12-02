import type { Migration } from '../migrate.ts';

/**
 * Invites and password resets (#312). `user_links` holds one-time links that set an account's
 * password: `invite` for an account with no sign-in method yet, `reset` for one that has a
 * password. Only the SHA-256 of a link's secret is stored. A link is used once (`used_at`),
 * expires (`expires_at`), and an account has at most one open link: issuing a new one deletes the
 * others. `created_by` is the admin who issued it; null when it came from the command line. A
 * link's issuer losing `users:manage` (disabled, or a role without it) deletes the links they
 * issued. `revoke_tokens`: using the link also revokes the account's API tokens.
 *
 * `users.last_sign_in_at`: the last sign-in, for the Users page. Existing accounts start from
 * their newest session, when they have one.
 */
export const userLinks: Migration = {
  version: 34,
  name: '0034_user_links',
  up(db) {
    db.exec(`
CREATE TABLE user_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
  created_at TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  revoke_tokens INTEGER NOT NULL DEFAULT 0 CHECK (revoke_tokens IN (0, 1))
);
CREATE INDEX user_links_created_by ON user_links (created_by);
CREATE INDEX user_links_user_id ON user_links (user_id);

ALTER TABLE users ADD COLUMN last_sign_in_at TEXT;
UPDATE users SET last_sign_in_at = (SELECT MAX(created_at) FROM sessions WHERE sessions.user_id = users.id);
`);
  },
};
