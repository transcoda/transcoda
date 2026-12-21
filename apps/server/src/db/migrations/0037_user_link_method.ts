import type { Migration } from '../migrate.ts';

/**
 * How a one-time link is taken up (#238): `password` sets the account's password, as every link
 * did before; `sso` binds the person's single sign-on identity to the account and sets no password,
 * so an admin can invite someone who never has one. Existing links keep `password`.
 */
export const userLinkMethod: Migration = {
  version: 37,
  name: '0037_user_link_method',
  up(db) {
    db.exec(`
ALTER TABLE user_links ADD COLUMN method TEXT NOT NULL DEFAULT 'password' CHECK (method IN ('password', 'sso'));
`);
  },
};
