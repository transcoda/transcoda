import type { Migration } from '../migrate.ts';

/**
 * Storage for single sign-on (#238). An OIDC identity is a `user_identities` row with
 * `provider = 'oidc'`, `subject` the provider's `sub` and `issuer` its `iss`: an account is found by
 * the pair `(issuer, subject)`, never by email or user name. `issuer` is null for `local`.
 * `last_used_at`: the identity's last sign-in. One identity per provider and account
 * (`user_identities_user_provider`): an account has at most one SSO link, as it has one password.
 *
 * `users.role_source`: `manual` (set on the Users page) or `idp` (set from the provider's groups at
 * each sign-in). `sessions.method`: how the session started, `local` (a password, an invite or a
 * reset link) or `oidc`. Every existing row keeps `manual` and `local`.
 */
export const oidcIdentities: Migration = {
  version: 36,
  name: '0036_oidc_identities',
  up(db) {
    db.exec(`
ALTER TABLE user_identities ADD COLUMN issuer TEXT;
ALTER TABLE user_identities ADD COLUMN last_used_at TEXT;
CREATE UNIQUE INDEX user_identities_user_provider ON user_identities (user_id, provider);
ALTER TABLE users ADD COLUMN role_source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE sessions ADD COLUMN method TEXT NOT NULL DEFAULT 'local';
`);
  },
};
