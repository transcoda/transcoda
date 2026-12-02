import type { Migration } from '../migrate.ts';

/**
 * User roles (#312). `users.role` names a role in the registry (`ROLES` in `@transcoda/shared`);
 * no CHECK, so a new role needs no table rebuild; an id the registry no longer knows reads as the
 * least role (`users.ts`).
 * New rows default to the least role; the accounts that exist (the one admin) become admins.
 * `disabled_at`: a disabled account signs in no more and its tokens stop (set from phase B on).
 *
 * `user_identities` links an account to how it signs in, `(provider, subject)`: `local` (the
 * password in `users.password_hash`, subject the user id) for every account today, OIDC later
 * (#238) with the provider's subject, without touching `users`.
 *
 * `libraries:write` is a new token scope for adding, changing and removing libraries, which
 * `jobs:manage` allowed until now: a token that has `jobs:manage` gets it, so it keeps working.
 */
export const userRoles: Migration = {
  version: 32,
  name: '0032_user_roles',
  up(db) {
    db.exec(`
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer';
ALTER TABLE users ADD COLUMN disabled_at TEXT;
UPDATE users SET role = 'admin';

CREATE TABLE user_identities (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX user_identities_user_id ON user_identities (user_id);
INSERT INTO user_identities (user_id, provider, subject, created_at)
  SELECT id, 'local', id, created_at FROM users;

UPDATE api_tokens SET scopes = json_insert(scopes, '$[#]', 'libraries:write')
  WHERE EXISTS (SELECT 1 FROM json_each(api_tokens.scopes) WHERE value = 'jobs:manage')
    AND NOT EXISTS (SELECT 1 FROM json_each(api_tokens.scopes) WHERE value = 'libraries:write');
`);
  },
};
