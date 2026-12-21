import crypto from 'node:crypto';
import type { User } from '@transcoda/contract';
import type { SsoErrorCode, SsoIntent } from '@transcoda/shared';
import * as client from 'openid-client';
import type { Database } from '../../db/open.ts';
import {
  addIdentity,
  findAccount,
  findUserIdByOidcIdentity,
  removeOidcIdentity,
  touchOidcIdentity,
} from '../../db/repos/users.ts';
import { OidcFlowError, type OidcIdentity, type OidcProvider } from './provider.ts';
import { safeReturnTo } from './return-to.ts';
import { OidcStateStore } from './state-store.ts';

/** Where each intent returns when the start named nowhere (or nowhere safe). */
const DEFAULT_RETURN: Record<SsoIntent, string> = {
  signin: '/',
  link: '/settings/account',
};

const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

export type FinishResult =
  | { ok: true; intent: 'signin'; user: User; returnTo: string }
  | { ok: true; intent: 'link'; user: User; returnTo: string; identity: OidcIdentity }
  | {
      ok: false;
      /** Unknown when the state matched nothing: the sign-in page shows it. */
      intent: SsoIntent | null;
      code: SsoErrorCode;
      returnTo: string | null;
      /** The account the identity belongs to, when there is one (the audit entry names it). */
      user: User | null;
    };

/**
 * The account an SSO identity signs in as: the one linked to exactly this `(issuer, subject)`.
 * Never by email or user name. A disabled account is refused; the provider can't enable it.
 */
export function resolveSignIn(
  db: Database,
  identity: OidcIdentity,
): { user: User } | { code: 'no_account' | 'disabled'; user: User | null } {
  const id = findUserIdByOidcIdentity(db, identity.issuer, identity.subject);
  const account = id === null ? null : findAccount(db, id);
  if (account === null) return { code: 'no_account', user: null };
  if (account.disabledAt !== null) return { code: 'disabled', user: account.user };
  return { user: account.user };
}

/**
 * Links `identity` to the account `userId`, replacing the account's earlier SSO link (one per
 * account; a changed issuer needs a new link). Refused with `taken` when the identity belongs to
 * another account.
 */
export function linkIdentity(
  db: Database,
  userId: string,
  identity: OidcIdentity,
  now: Date,
): 'linked' | 'taken' {
  try {
    return db.transaction(() => {
      const owner = findUserIdByOidcIdentity(db, identity.issuer, identity.subject);
      if (owner === userId) return 'linked' as const;
      if (owner !== null) return 'taken' as const;
      removeOidcIdentity(db, userId);
      addIdentity(db, userId, 'oidc', identity.subject, now, identity.issuer);
      return 'linked' as const;
    })();
  } catch (err) {
    // The same subject stored under an earlier issuer, by another account.
    if (String((err as { code?: unknown }).code).startsWith('SQLITE_CONSTRAINT')) return 'taken';
    throw err;
  }
}

export interface OidcServiceDeps {
  db: Database;
  provider: OidcProvider;
  now: () => Date;
  /** Pending sign-ins (default: a new store on `now`). */
  store?: OidcStateStore;
}

/**
 * Single sign-on, start to finish (docs/users.md, "Single sign-on"). `start` makes the `state`,
 * `nonce` and PKCE verifier, keeps them server-side with the intent and where to return, and binds
 * them to a random value for the browser's `tcd_oidc` cookie. `finish` takes the stored entry
 * (once), checks the cookie, lets the provider check the response and the ID token, and resolves
 * the account. Sessions, cookies and the audit log are the route's (`http/oidc.ts`).
 */
export class OidcService {
  readonly store: OidcStateStore;

  constructor(private readonly deps: OidcServiceDeps) {
    this.store = deps.store ?? new OidcStateStore(deps.now);
  }

  get name(): string {
    return this.deps.provider.name;
  }

  /**
   * A new sign-in: the provider URL to send the browser to, and the binding value for its
   * `tcd_oidc` cookie. `userId` is the signed-in account for `link`. Throws `OidcFlowError` when
   * the provider can't be reached.
   */
  async start(input: {
    intent: SsoIntent;
    returnTo: string | null;
    userId: string | null;
  }): Promise<{ url: URL; binding: string }> {
    const state = client.randomState();
    const nonce = client.randomNonce();
    const codeVerifier = client.randomPKCECodeVerifier();
    const binding = crypto.randomBytes(32).toString('base64url');
    const url = await this.deps.provider.authorizationUrl({ state, nonce, codeVerifier });
    this.store.put(state, {
      intent: input.intent,
      bindingHash: sha256(binding),
      nonce,
      codeVerifier,
      returnTo: safeReturnTo(input.returnTo, DEFAULT_RETURN[input.intent]),
      userId: input.intent === 'link' ? input.userId : null,
    });
    return { url, binding };
  }

  /**
   * Finishes the sign-in the callback's `query` belongs to. `binding` is the browser's `tcd_oidc`
   * cookie; `sessionUserId` the account the callback request is signed in as, if any.
   */
  async finish(input: {
    query: URLSearchParams;
    binding: string | null;
    sessionUserId: string | null;
  }): Promise<FinishResult> {
    const state = input.query.get('state');
    const pending = state ? this.store.take(state) : null;
    const fail = (code: SsoErrorCode, user: User | null = null): FinishResult => ({
      ok: false,
      intent: pending?.intent ?? null,
      code,
      returnTo: pending?.returnTo ?? null,
      user,
    });
    if (state === null || pending === null) return fail('expired');
    // The browser that finishes must be the one that started: a callback carried to another
    // browser (a phished link) has no matching cookie.
    if (input.binding === null || !sameHash(sha256(input.binding), pending.bindingHash)) {
      return fail('expired');
    }
    // Linking finishes in the session that started it.
    if (
      pending.intent === 'link' &&
      (pending.userId === null || pending.userId !== input.sessionUserId)
    ) {
      return fail('expired');
    }
    let identity: OidcIdentity;
    try {
      identity = await this.deps.provider.finish(input.query, {
        state,
        nonce: pending.nonce,
        codeVerifier: pending.codeVerifier,
      });
    } catch (err) {
      if (err instanceof OidcFlowError) return fail(err.code);
      throw err;
    }
    const { db } = this.deps;
    const now = this.deps.now();
    if (pending.intent === 'link') {
      const userId = pending.userId as string;
      const account = findAccount(db, userId);
      if (account === null || account.disabledAt !== null) return fail('disabled', account?.user);
      if (linkIdentity(db, userId, identity, now) === 'taken') return fail('taken', account.user);
      touchOidcIdentity(db, userId, now);
      return { ok: true, intent: 'link', user: account.user, returnTo: pending.returnTo, identity };
    }
    const resolved = resolveSignIn(db, identity);
    if ('code' in resolved) return fail(resolved.code, resolved.user);
    touchOidcIdentity(db, resolved.user.id, now);
    return { ok: true, intent: 'signin', user: resolved.user, returnTo: pending.returnTo };
  }
}
