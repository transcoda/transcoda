import crypto from 'node:crypto';
import type { User } from '@transcoda/contract';
import { z } from 'zod';
import { openLinkFor, useUserLink } from '../../auth/accounts.ts';
import { userActor } from '../../auth/audit.ts';
import { clearSessionCookie, oidcCookie, sessionCookie } from '../../auth/cookies.ts';
import { csrfTokenFor } from '../../auth/csrf.ts';
import { ALWAYS_ALLOWED_HOSTS, hostnameOf } from '../../auth/host-check.ts';
import { OidcFlowError } from '../../auth/oidc/provider.ts';
import { STATE_TTL_MS } from '../../auth/oidc/state-store.ts';
import { hashPassword, needsRehash, verifyPassword } from '../../auth/password.ts';
import { clientIp, isHttps, requestHost } from '../../auth/request-info.ts';
import type { Database } from '../../db/open.ts';
import {
  deleteOtherSessions,
  deleteOtherSessionsByMethod,
  deleteSession,
  findSession,
} from '../../db/repos/sessions.ts';
import { getSetting, setSetting } from '../../db/repos/settings.ts';
import {
  countUsers,
  createUser,
  currentPasswordHash,
  findOidcIdentity,
  findUserByUsername,
  hasIdentity,
  removeOidcIdentity,
  replacePasswordHash,
  setLastSignIn,
  type UserWithHash,
} from '../../db/repos/users.ts';
import { readAppearance } from '../../settings.ts';
import { recordAudit } from '../audit.ts';
import type { ServerContext } from '../context.ts';
import {
  os,
  publicProcedure,
  requireHumanSessionWith,
  requireSameOrigin,
  requireSession,
} from '../middleware.ts';

class SetupAlreadyDone extends Error {}

/** Never let the password hash reach a response. */
const publicUser = ({ id, username, role, createdAt }: UserWithHash): User => ({
  id,
  username,
  role,
  createdAt,
});

let dummyHash: Promise<string> | undefined;
/**
 * A real argon2id hash (current params) of a random, never-revealed password, computed once
 * lazily. Verifying unknown usernames against it keeps login timing equal to a wrong password.
 */
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(crypto.randomBytes(32).toString('base64url')).catch((e: unknown) => {
    dummyHash = undefined; // let the next login retry instead of caching the failure
    throw e;
  });
  return dummyHash;
}

function secure(context: ServerContext): boolean {
  return isHttps(context.req, context.remoteAddr, context.deps.trustedProxies);
}

/** Fails loudly: a dropped Set-Cookie would silently break login/logout. */
function appendSetCookie(context: ServerContext, value: string): void {
  if (!context.resHeaders)
    throw new Error('resHeaders missing: ResponseHeadersPlugin not installed');
  context.resHeaders.append('set-cookie', value);
}

/** Signs `userId` in: a new session and its cookie, and the account's last sign-in. */
function startSession(context: ServerContext, userId: string): void {
  const session = context.deps.sessions.create(userId);
  setLastSignIn(context.deps.db, userId, context.deps.now());
  appendSetCookie(
    context,
    sessionCookie(session.id, { secure: secure(context), expires: session.expiresAt }),
  );
}

/** Add the setup request's effective hostname (see `requestHost`) to `allowed_hosts` (deduplicated; always-allowed hosts skipped). */
function recordHost(db: Database, host: string | null, now: Date): void {
  const name = hostnameOf(host);
  if (name === null || ALWAYS_ALLOWED_HOSTS.includes(name)) return;
  let stored: string[] = [];
  try {
    stored = getSetting(db, 'allowed_hosts', z.array(z.string())) ?? [];
  } catch {
    stored = [];
  }
  if (stored.includes(name)) return;
  setSetting(db, 'allowed_hosts', [...stored, name], now);
}

function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

export const setup = os.auth.setup
  .use(requireSameOrigin)
  .handler(async ({ input, context, errors }) => {
    const { db } = context.deps;
    if (countUsers(db) > 0) throw errors.SETUP_ALREADY_DONE();
    const passwordHash = await hashPassword(input.password);
    const now = context.deps.now();
    let created: UserWithHash;
    try {
      // Re-check inside the transaction: a concurrent setup may have won while we were hashing.
      created = db.transaction(() => {
        if (countUsers(db) > 0) throw new SetupAlreadyDone();
        // The first account administers the server (docs/dev/server-api.md, "Auth").
        const user = createUser(db, { username: input.username, passwordHash, role: 'admin' }, now);
        recordHost(
          db,
          requestHost(context.req, context.remoteAddr, context.deps.trustedProxies),
          now,
        );
        return user;
      })();
    } catch (e) {
      if (e instanceof SetupAlreadyDone || isUniqueViolation(e)) throw errors.SETUP_ALREADY_DONE();
      throw e;
    }
    startSession(context, created.id);
    recordAudit(context, 'auth.setup', { actor: userActor(created) });
    return { user: publicUser(created) };
  });

export const login = os.auth.login
  .use(requireSameOrigin)
  .handler(async ({ input, context, errors }) => {
    const { db, limiter } = context.deps;
    const ip = clientIp(context.req, context.remoteAddr, context.deps.trustedProxies);
    const keys = [`ip:${ip}`, `user:${input.username.toLowerCase()}`];
    const gate = limiter.check(keys);
    if (!gate.allowed) {
      throw errors.RATE_LIMITED({
        data: { retryAfterSeconds: Math.ceil(gate.retryAfterMs / 1000) },
      });
    }

    // Reserve the attempt before the (async) verify so a parallel burst cannot all pass `check`;
    // `check` + `recordFailure` run with no await between them. Cleared again on success.
    limiter.recordFailure(keys);
    // Only an enabled account with a password (a `local` identity) signs in here; one that signs
    // in elsewhere (OIDC, #238) is treated like an unknown name.
    const found = findUserByUsername(db, input.username);
    const user = found && hasIdentity(db, found.id, 'local') ? found : null;
    const ok = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));
    if (!user || !ok) {
      // The account is named only when it exists: a typed name that matches none (perhaps a
      // password typed in the wrong field) is never stored.
      recordAudit(context, 'auth.sign_in_failed', {
        actor: {
          kind: 'anonymous',
          userId: user?.id ?? null,
          name: user?.username ?? null,
          tokenId: null,
          tokenName: null,
        },
      });
      throw errors.INVALID_CREDENTIALS();
    }
    limiter.recordSuccess(keys);

    let verified = user.passwordHash;
    if (needsRehash(verified)) {
      const rehashed = await hashPassword(input.password);
      if (replacePasswordHash(db, user.id, verified, rehashed)) verified = rehashed;
    }
    // The verify (and a rehash) awaited: a password reset or a disable may have landed meanwhile,
    // ending the account's sessions. Checked again with no await before the session starts, so a
    // sign-in with the old password never outlives the reset.
    if (currentPasswordHash(db, user.id) !== verified) throw errors.INVALID_CREDENTIALS();
    // Rotation: drop the session the request arrived with, then issue a fresh id.
    if (context.auth.kind === 'session') deleteSession(db, context.auth.sessionIdHash);
    startSession(context, user.id);
    recordAudit(context, 'auth.signed_in', {
      actor: userActor(user),
      details: { method: 'local' },
    });
    return { user: publicUser(user) };
  });

/**
 * Ends the session, always. A single sign-on session with `TRANSCODA_OIDC_LOGOUT=idp` also gets
 * the provider's end-session URL, so the browser ends the provider's session too; a password
 * session never goes to the provider.
 */
export const logout = os.auth.logout.use(requireSession).handler(async ({ context }) => {
  const { db, oidc } = context.deps;
  const method = findSession(db, context.auth.sessionIdHash)?.method ?? 'local';
  deleteSession(db, context.auth.sessionIdHash);
  appendSetCookie(context, clearSessionCookie({ secure: secure(context) }));
  recordAudit(context, 'auth.signed_out');
  const redirectTo = method === 'oidc' && oidc !== null ? await oidc.signOutUrl() : null;
  return { ok: true as const, redirectTo: redirectTo?.href ?? null };
});

export const me = os.auth.me.use(publicProcedure).handler(({ context }) => {
  const { auth, deps } = context;
  const appearance = readAppearance(deps.db);
  return {
    setupRequired: deps.setupRequired(),
    user: auth.kind === 'none' ? null : auth.user,
    permissions: auth.kind === 'none' ? [] : [...auth.permissions],
    csrfToken: auth.kind === 'session' ? csrfTokenFor(deps.secretKey, auth.sessionIdHash) : null,
    // The theme applies before sign-in too; the server name is for signed-in callers only.
    appearance: {
      ...appearance,
      serverName: auth.kind === 'none' ? null : appearance.serverName,
    },
    sso: deps.oidc === null ? null : { name: deps.oidc.name },
  };
});

/** The signed-in person's own single sign-on link: whether there is one, and since when. */
export const ssoLink = os.auth.ssoLink.use(requireSession).handler(({ context }) => {
  const { db, oidc } = context.deps;
  const { user } = context.auth;
  const identity = findOidcIdentity(db, user.id);
  return {
    provider: oidc === null ? null : oidc.name,
    linked:
      identity === null ? null : { createdAt: identity.createdAt, lastUsedAt: identity.lastUsedAt },
    hasPassword: hasIdentity(db, user.id, 'local'),
  };
});

/**
 * Removes the signed-in person's own single sign-on link, while they keep a password to sign in
 * with. Their other single sign-on sessions end with it; the one making the change stays.
 */
export const unlinkSso = os.auth.unlinkSso
  .use(requireHumanSessionWith('Single sign-on is unlinked in the UI'))
  .handler(({ context, errors }) => {
    const { db } = context.deps;
    const { user, sessionIdHash } = context.auth;
    const outcome = db.transaction(() => {
      if (findOidcIdentity(db, user.id) === null) return 'none' as const;
      if (!hasIdentity(db, user.id, 'local')) return 'last' as const;
      removeOidcIdentity(db, user.id);
      deleteOtherSessionsByMethod(db, user.id, 'oidc', sessionIdHash);
      return 'removed' as const;
    })();
    if (outcome === 'none') throw errors.NOT_FOUND({ message: 'No single sign-on link' });
    if (outcome === 'last') throw errors.SSO_LAST_SIGN_IN();
    recordAudit(context, 'user.identity_unlinked', {
      target: { kind: 'user', id: user.id, name: user.username },
      details: { provider: 'oidc' },
    });
    return { ok: true as const };
  });

/**
 * A person's browser session only (CSRF-checked; every API token is refused, whatever its scopes).
 * Rate-limited like login (IP + username). Signs the user out of their other browser sessions;
 * API tokens keep working.
 */
export const changePassword = os.auth.changePassword
  .use(requireHumanSessionWith('Passwords are changed in the UI'))
  .handler(async ({ input, context, errors }) => {
    const { db, limiter } = context.deps;
    const { user, sessionIdHash } = context.auth;
    const ip = clientIp(context.req, context.remoteAddr, context.deps.trustedProxies);
    const keys = [`ip:${ip}`, `user:${user.username.toLowerCase()}`];
    const gate = limiter.check(keys);
    if (!gate.allowed) {
      throw errors.RATE_LIMITED({
        data: { retryAfterSeconds: Math.ceil(gate.retryAfterMs / 1000) },
      });
    }
    // Reserved before the async verify, as in login, so a parallel burst cannot all pass `check`.
    limiter.recordFailure(keys);
    const stored = findUserByUsername(db, user.username);
    const ok = await verifyPassword(
      input.currentPassword,
      stored?.passwordHash ?? (await getDummyHash()),
    );
    if (!stored || !ok) {
      throw errors.INVALID_CREDENTIALS({ message: 'The current password is wrong' });
    }
    limiter.recordSuccess(keys);
    const passwordHash = await hashPassword(input.newPassword);
    // Only over the password just verified: a reset that landed during the awaits wins.
    const changed = db.transaction(() => {
      if (!replacePasswordHash(db, user.id, stored.passwordHash, passwordHash)) return false;
      deleteOtherSessions(db, user.id, sessionIdHash);
      return true;
    })();
    if (!changed) {
      throw errors.INVALID_CREDENTIALS({ message: 'The current password is wrong' });
    }
    recordAudit(context, 'auth.password_changed', {
      target: { kind: 'user', id: user.id, name: user.username },
    });
    return { ok: true as const };
  });

/**
 * The rate limit of the link procedures, by client address: its own key, so guessing links never
 * locks the address out of signing in, and the other way round. A link's secret has 256 bits, so
 * the limit is a brake on noise, not what makes links safe.
 */
function linkGate(context: ServerContext): {
  keys: string[];
  retryAfterSeconds: number | null;
} {
  const ip = clientIp(context.req, context.remoteAddr, context.deps.trustedProxies);
  const keys = [`link-ip:${ip}`];
  const gate = context.deps.limiter.check(keys);
  return {
    keys,
    retryAfterSeconds: gate.allowed ? null : Math.ceil(gate.retryAfterMs / 1000),
  };
}

/**
 * Who an invite or password-reset link is for, so the page can name the account before the
 * password is chosen. Every link that can't be used (unknown, used, expired, replaced, a disabled
 * account) gets the same LINK_INVALID, and counts against the rate limit.
 */
export const linkInfo = os.auth.linkInfo
  .use(requireSameOrigin)
  .handler(({ input, context, errors }) => {
    const gate = linkGate(context);
    if (gate.retryAfterSeconds !== null) {
      throw errors.RATE_LIMITED({ data: { retryAfterSeconds: gate.retryAfterSeconds } });
    }
    const found = openLinkFor(context.deps.db, input.token, context.deps.now());
    if (!found) {
      context.deps.limiter.recordFailure(gate.keys);
      throw errors.LINK_INVALID();
    }
    const { oidc } = context.deps;
    return {
      username: found.account.user.username,
      kind: found.link.kind,
      method: found.link.method,
      revokeTokens: found.link.revokeTokens,
      expiresAt: found.link.expiresAt,
      sso: found.link.method === 'sso' && oidc !== null ? { name: oidc.name } : null,
    };
  });

/**
 * Starts taking up a single sign-on invite link: the link's secret goes into the pending sign-in
 * (server memory, never a URL), the browser gets the sign-in's binding cookie, and the answer is
 * the provider URL to go to. The callback uses the link up (`useSsoLink`). Same-origin and
 * rate-limited like the other link procedures; a password link is refused like a bad one.
 */
export const ssoInvite = os.auth.ssoInvite
  .use(requireSameOrigin)
  .handler(async ({ input, context, errors }) => {
    const { limiter, oidc } = context.deps;
    const gate = linkGate(context);
    if (gate.retryAfterSeconds !== null) {
      throw errors.RATE_LIMITED({ data: { retryAfterSeconds: gate.retryAfterSeconds } });
    }
    const found = openLinkFor(context.deps.db, input.token, context.deps.now());
    if (found?.link.method !== 'sso') {
      limiter.recordFailure(gate.keys);
      throw errors.LINK_INVALID();
    }
    if (oidc === null) throw errors.SSO_UNAVAILABLE();
    let started: { url: URL; binding: string };
    try {
      started = await oidc.start({
        intent: 'invite',
        returnTo: null,
        userId: null,
        linkToken: input.token,
      });
    } catch (err) {
      if (err instanceof OidcFlowError) {
        limiter.recordFailure(gate.keys);
        throw errors.SSO_UNAVAILABLE({
          message: `Couldn't reach ${oidc.name}. Try again in a moment.`,
        });
      }
      throw err;
    }
    appendSetCookie(
      context,
      oidcCookie(started.binding, { secure: secure(context), maxAgeSeconds: STATE_TTL_MS / 1000 }),
    );
    return { url: started.url.href };
  });

/**
 * Sets the password from a one-time link and signs the account in. The link is used up in the same
 * transaction that sets the password, so it works once; a reset also ends every other session of
 * the account; a link issued with `revokeTokens` also revokes its API tokens. Same-origin and
 * rate-limited like login.
 */
export const acceptLink = os.auth.acceptLink
  .use(requireSameOrigin)
  .handler(async ({ input, context, errors }) => {
    const { db, limiter } = context.deps;
    const gate = linkGate(context);
    if (gate.retryAfterSeconds !== null) {
      throw errors.RATE_LIMITED({ data: { retryAfterSeconds: gate.retryAfterSeconds } });
    }
    // Every attempt counts before the first await, as at login, so a burst of parallel requests
    // cannot all pass the gate and each run the (slow) hash. Cleared again when the link is used.
    limiter.recordFailure(gate.keys);
    // A bad link fails before the hash; a good one is checked again when it is used. A single
    // sign-on link never sets a password.
    if (openLinkFor(db, input.token, context.deps.now())?.link.method !== 'password') {
      throw errors.LINK_INVALID();
    }
    const passwordHash = await hashPassword(input.password);
    const used = useUserLink(db, { token: input.token, passwordHash, now: context.deps.now() });
    if (!used) throw errors.LINK_INVALID();
    limiter.recordSuccess(gate.keys);
    const { user } = used.account;
    // Rotation: whoever this browser was signed in as before, it is now this account.
    if (context.auth.kind === 'session') deleteSession(db, context.auth.sessionIdHash);
    startSession(context, user.id);
    const who = {
      actor: userActor(user),
      target: { kind: 'user', id: user.id, name: user.username },
    };
    recordAudit(context, used.kind === 'invite' ? 'user.invite_used' : 'user.password_reset', who);
    if (used.revokeTokens) {
      recordAudit(context, 'user.tokens_revoked', {
        ...who,
        details: { count: used.tokensRevoked, reason: 'password_reset' },
      });
    }
    return { user };
  });
