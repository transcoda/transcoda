import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db/open.ts';
import { findSession, insertSession } from '../db/repos/sessions.ts';
import { setSetting } from '../db/repos/settings.ts';
import { insertToken, listTokens } from '../db/repos/tokens.ts';
import {
  createInvitedUser,
  createUser,
  findAccount,
  findUserById,
  findUserByUsername,
  hasIdentity,
} from '../db/repos/users.ts';
import { createTestDb } from '../db/testing.ts';
import {
  AccountRefused,
  changeRole,
  disableAccount,
  enableAccount,
  hashLinkToken,
  issueUserLink,
  linkDays,
  listManagedUsers,
  openLinkFor,
  useUserLink,
} from './accounts.ts';

const now = new Date('2026-03-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(now.getTime() + ms);

describe('accounts', () => {
  let db: Database;
  beforeEach(() => {
    db = createTestDb();
  });
  afterEach(() => db.close());

  const admin = (username = 'robin') =>
    createUser(db, { username, passwordHash: 'h', role: 'admin' }, now);
  const account = (id: string) => {
    const a = findAccount(db, id);
    if (!a) throw new Error('no account');
    return a;
  };
  const session = (userId: string, idHash: string) =>
    insertSession(db, { idHash, userId, now, expiresAt: at(DAY).toISOString() });
  const apiToken = (id: string, userId: string) =>
    insertToken(db, {
      id,
      userId,
      name: id,
      tokenHash: `hash-${id}`,
      scopes: ['read'],
      createdAt: now.toISOString(),
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
    });
  const revoked = (userId: string) => listTokens(db, userId).map((t) => t.revokedAt !== null);

  describe('links', () => {
    it('are tcl_ and 256 random bits, stored only as their SHA-256, and different every time', () => {
      const sam = createInvitedUser(db, { username: 'sam', role: 'viewer' }, now);
      const tokens = new Set<string>();
      for (let i = 0; i < 50; i++) tokens.add(issueUserLink(db, account(sam.id), null, now).token);
      expect(tokens.size).toBe(50);
      for (const token of tokens) expect(token).toMatch(/^tcl_[A-Za-z0-9_-]{43}$/);
      const last = [...tokens].at(-1) as string;
      const stored = db.prepare('SELECT * FROM user_links').all() as Record<string, unknown>[];
      // Issuing a link replaces the account's earlier ones.
      expect(stored).toHaveLength(1);
      expect(stored[0]?.token_hash).toBe(hashLinkToken(last));
      expect(JSON.stringify(stored)).not.toContain(last);
    });

    it('invite an account with no password and reset one that has a password', () => {
      const sam = createInvitedUser(db, { username: 'sam', role: 'viewer' }, now);
      const robin = admin();
      const invite = issueUserLink(db, account(sam.id), robin.id, now);
      expect(invite).toMatchObject({ kind: 'invite', path: `/invite#${invite.token}` });
      expect(issueUserLink(db, account(robin.id), null, now).kind).toBe('reset');
    });

    it('expire after users.linkDays, 7 by default; a row out of bounds reads as the default', () => {
      const sam = createInvitedUser(db, { username: 'sam', role: 'viewer' }, now);
      expect(issueUserLink(db, account(sam.id), null, now).expiresAt).toBe(
        at(7 * DAY).toISOString(),
      );
      setSetting(db, 'users.linkDays', 2, now);
      const link = issueUserLink(db, account(sam.id), null, now);
      expect(link.expiresAt).toBe(at(2 * DAY).toISOString());
      expect(openLinkFor(db, link.token, at(2 * DAY - 1))).not.toBeNull();
      expect(openLinkFor(db, link.token, at(2 * DAY))).toBeNull();
      setSetting(db, 'users.linkDays', 365, now);
      expect(linkDays(db)).toBe(7);
    });

    it('an invite sets the first password, adds the password sign-in and works once', () => {
      const sam = createInvitedUser(db, { username: 'sam', role: 'operator' }, now);
      expect(findUserByUsername(db, 'sam')).not.toBeNull();
      expect(hasIdentity(db, sam.id, 'local')).toBe(false);
      const { token } = issueUserLink(db, account(sam.id), null, now);
      expect(openLinkFor(db, token, now)?.account.user.username).toBe('sam');

      const used = useUserLink(db, { token, passwordHash: 'argon', now: at(1000) });
      expect(used?.kind).toBe('invite');
      expect(hasIdentity(db, sam.id, 'local')).toBe(true);
      expect(findUserByUsername(db, 'sam')?.passwordHash).toBe('argon');
      expect(account(sam.id).lastSignInAt).toBe(at(1000).toISOString());
      expect(useUserLink(db, { token, passwordHash: 'again', now: at(2000) })).toBeNull();
      expect(openLinkFor(db, token, at(2000))).toBeNull();
      expect(findUserByUsername(db, 'sam')?.passwordHash).toBe('argon');
    });

    it('a reset replaces the password and ends every session of that account only', () => {
      const robin = admin();
      const kai = admin('kai');
      session(robin.id, 'r1');
      session(robin.id, 'r2');
      session(kai.id, 'k1');
      const { token } = issueUserLink(db, account(robin.id), kai.id, now);
      expect(useUserLink(db, { token, passwordHash: 'new', now })?.kind).toBe('reset');
      expect(findSession(db, 'r1')).toBeNull();
      expect(findSession(db, 'r2')).toBeNull();
      expect(findSession(db, 'k1')).not.toBeNull();
      expect(findUserByUsername(db, 'robin')?.passwordHash).toBe('new');
    });

    it("keep the account's API tokens, unless issued to revoke them when used", () => {
      const robin = admin();
      const kai = admin('kai');
      apiToken('r1', robin.id);
      apiToken('k1', kai.id);
      const keep = issueUserLink(db, account(robin.id), kai.id, now);
      expect(keep.revokeTokens).toBe(false);
      expect(useUserLink(db, { token: keep.token, passwordHash: 'a', now })).toMatchObject({
        revokeTokens: false,
        tokensRevoked: 0,
      });
      expect(revoked(robin.id)).toEqual([false]);

      apiToken('r2', robin.id);
      const revoke = issueUserLink(db, account(robin.id), kai.id, now, { revokeTokens: true });
      expect(openLinkFor(db, revoke.token, now)?.link.revokeTokens).toBe(true);
      // Nothing is revoked until the link is used.
      expect(revoked(robin.id)).toEqual([false, false]);
      expect(useUserLink(db, { token: revoke.token, passwordHash: 'b', now })).toMatchObject({
        kind: 'reset',
        revokeTokens: true,
        tokensRevoked: 2,
      });
      expect(revoked(robin.id)).toEqual([true, true]);
      expect(revoked(kai.id)).toEqual([false]);
    });

    it("leave the account's worker tokens alone: removing the worker revokes one", () => {
      const robin = admin();
      const kai = admin('kai');
      apiToken('r1', robin.id);
      db.prepare(
        `INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES ('w1', ?, 'Worker: Attic', 'hash-w1', '["worker"]', ?)`,
      ).run(robin.id, now.toISOString());
      const link = issueUserLink(db, account(robin.id), kai.id, now, { revokeTokens: true });
      expect(useUserLink(db, { token: link.token, passwordHash: 'b', now })).toMatchObject({
        tokensRevoked: 1,
      });
      expect(revoked(robin.id)).toEqual([true]);
      expect(db.prepare(`SELECT revoked_at FROM api_tokens WHERE id = 'w1'`).get()).toEqual({
        revoked_at: null,
      });
    });

    it('issued by an admin stop working when that admin is disabled', () => {
      const robin = admin();
      const kai = admin('kai');
      const lee = admin('lee');
      const sam = createInvitedUser(db, { username: 'sam', role: 'admin' }, now);
      const ash = createUser(db, { username: 'ash', passwordHash: 'h', role: 'viewer' }, now);
      // kai, about to be removed, keeps an admin invite and a reset link for another admin.
      const invite = issueUserLink(db, account(sam.id), kai.id, now);
      const reset = issueUserLink(db, account(lee.id), kai.id, now);
      const fromRobin = issueUserLink(db, account(ash.id), robin.id, now);
      disableAccount(db, { actorId: robin.id, id: kai.id, now });
      expect(openLinkFor(db, invite.token, now)).toBeNull();
      expect(openLinkFor(db, reset.token, now)).toBeNull();
      expect(useUserLink(db, { token: reset.token, passwordHash: 'x', now })).toBeNull();
      expect(openLinkFor(db, fromRobin.token, now)).not.toBeNull();
    });

    it('issued by an admin stop working when their new role cannot manage users', () => {
      const robin = admin();
      const kai = admin('kai');
      const lee = admin('lee');
      const ash = createUser(db, { username: 'ash', passwordHash: 'h', role: 'viewer' }, now);
      const fromKai = issueUserLink(db, account(lee.id), kai.id, now);
      const fromLee = issueUserLink(db, account(ash.id), lee.id, now);
      // Still an admin: the links stay.
      changeRole(db, { actorId: robin.id, id: kai.id, role: 'admin' });
      expect(openLinkFor(db, fromKai.token, now)).not.toBeNull();
      changeRole(db, { actorId: robin.id, id: kai.id, role: 'editor' });
      expect(openLinkFor(db, fromKai.token, now)).toBeNull();
      expect(openLinkFor(db, fromLee.token, now)).not.toBeNull();
    });

    it('stop working when replaced, or when the account is disabled', () => {
      const robin = admin();
      const sam = createInvitedUser(db, { username: 'sam', role: 'viewer' }, now);
      const first = issueUserLink(db, account(sam.id), robin.id, now);
      const second = issueUserLink(db, account(sam.id), robin.id, now);
      expect(openLinkFor(db, first.token, now)).toBeNull();
      expect(openLinkFor(db, second.token, now)).not.toBeNull();
      disableAccount(db, { actorId: robin.id, id: sam.id, now });
      expect(openLinkFor(db, second.token, now)).toBeNull();
      expect(useUserLink(db, { token: second.token, passwordHash: 'x', now })).toBeNull();
      expect(openLinkFor(db, `tcl_${'A'.repeat(43)}`, now)).toBeNull();
    });
  });

  describe('roles and disabling', () => {
    it('lists every account with its status, sign-in methods and open link', () => {
      const robin = admin();
      const sam = createInvitedUser(db, { username: 'sam', role: 'viewer' }, at(1));
      const kai = createUser(db, { username: 'kai', passwordHash: 'h', role: 'editor' }, at(2));
      const link = issueUserLink(db, account(sam.id), robin.id, now);
      disableAccount(db, { actorId: robin.id, id: kai.id, now });
      expect(listManagedUsers(db, now)).toEqual([
        expect.objectContaining({ username: 'robin', status: 'active', signInMethods: ['local'] }),
        expect.objectContaining({
          username: 'sam',
          status: 'invited',
          signInMethods: [],
          link: {
            kind: 'invite',
            method: 'password',
            createdAt: link.createdAt,
            expiresAt: link.expiresAt,
            revokeTokens: false,
          },
        }),
        expect.objectContaining({ username: 'kai', status: 'disabled', link: null }),
      ]);
      // An expired link is not listed.
      expect(listManagedUsers(db, at(8 * DAY))[1]?.link).toBeNull();
    });

    it('disabling ends sessions and stops sign-in; enabling lets the account back in', () => {
      const robin = admin();
      const kai = admin('kai');
      session(kai.id, 'k1');
      expect(disableAccount(db, { actorId: robin.id, id: kai.id, now })).toBe(true);
      expect(disableAccount(db, { actorId: robin.id, id: kai.id, now })).toBe(false);
      expect(findSession(db, 'k1')).toBeNull();
      expect(findUserById(db, kai.id)).toBeNull();
      expect(findUserByUsername(db, 'kai')).toBeNull();
      expect(enableAccount(db, kai.id)).toBe(true);
      expect(enableAccount(db, kai.id)).toBe(false);
      expect(findUserById(db, kai.id)?.username).toBe('kai');
    });

    it('nobody changes their own role or disables themselves', () => {
      const robin = admin();
      admin('kai');
      const refused = (fn: () => unknown) => {
        try {
          fn();
        } catch (e) {
          return e instanceof AccountRefused ? e.reason : 'other';
        }
        return 'allowed';
      };
      expect(
        refused(() => changeRole(db, { actorId: robin.id, id: robin.id, role: 'viewer' })),
      ).toBe('self');
      expect(refused(() => disableAccount(db, { actorId: robin.id, id: robin.id, now }))).toBe(
        'self',
      );
      expect(refused(() => changeRole(db, { actorId: robin.id, id: 'nope', role: 'viewer' }))).toBe(
        'not-found',
      );
    });

    it('keeps an enabled admin who can sign in: the last one is not demoted or disabled', () => {
      const robin = admin();
      // An invited admin can't sign in yet, so it does not count.
      const sam = createInvitedUser(db, { username: 'sam', role: 'admin' }, now);
      const reason = (fn: () => unknown) => {
        try {
          fn();
          return 'allowed';
        } catch (e) {
          return e instanceof AccountRefused ? e.reason : 'other';
        }
      };
      expect(reason(() => changeRole(db, { actorId: sam.id, id: robin.id, role: 'editor' }))).toBe(
        'last-admin',
      );
      expect(reason(() => disableAccount(db, { actorId: sam.id, id: robin.id, now }))).toBe(
        'last-admin',
      );
      // Refused changes leave nothing behind.
      expect(account(robin.id)).toMatchObject({ user: { role: 'admin' }, disabledAt: null });

      const kai = admin('kai');
      expect(changeRole(db, { actorId: kai.id, id: robin.id, role: 'editor' })).toBe('admin');
      expect(reason(() => disableAccount(db, { actorId: robin.id, id: kai.id, now }))).toBe(
        'last-admin',
      );
      expect(reason(() => changeRole(db, { actorId: null, id: kai.id, role: 'viewer' }))).toBe(
        'last-admin',
      );
    });
  });
});
