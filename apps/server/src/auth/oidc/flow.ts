import crypto from 'node:crypto';
import type { User } from '@transcoda/contract';
import type { SsoErrorCode, SsoIntent } from '@transcoda/shared';
import * as client from 'openid-client';
import type { Database } from '../../db/open.ts';
import type { UserLinkKind } from '../../db/repos/user-links.ts';
import { findAccount, touchOidcIdentity } from '../../db/repos/users.ts';
import {
  createAtFirstSignIn,
  linkIdentity,
  type RoleSync,
  resolveSignIn,
  syncRole,
  useSsoLink,
} from './accounts.ts';
import { OidcFlowError, type OidcIdentity, type OidcProvider } from './provider.ts';
import { safeReturnTo } from './return-to.ts';
import { OidcStateStore } from './state-store.ts';

/** Where each intent returns when the start named nowhere (or nowhere safe). */
const DEFAULT_RETURN: Record<SsoIntent, string> = {
  signin: '/',
  link: '/settings/account',
  invite: '/',
};

const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

export type FinishResult =
  | {
      ok: true;
      intent: 'signin';
      user: User;
      returnTo: string;
      /** The account was made at this first sign-in (`TRANSCODA_OIDC_AUTO_CREATE`). */
      created: boolean;
      sync: RoleSync;
    }
  | { ok: true; intent: 'link'; user: User; returnTo: string; identity: OidcIdentity }
  | {
      ok: true;
      intent: 'invite';
      user: User;
      returnTo: string;
      kind: UserLinkKind;
      revokeTokens: boolean;
      tokensRevoked: number;
      sync: RoleSync;
    }
  | {
      ok: false;
      /** Unknown when the state matched nothing: the sign-in page shows it. */
      intent: SsoIntent | null;
      code: SsoErrorCode;
      returnTo: string | null;
      /** The account the identity belongs to, when there is one (the audit entry names it). */
      user: User | null;
    };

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

  /** Roles can come from the provider's groups (`TRANSCODA_OIDC_ROLE_MAP`). */
  get rolesFromGroups(): boolean {
    return this.deps.provider.config.roleMap !== null;
  }

  /** An account is made at a person's first sign-in (`TRANSCODA_OIDC_AUTO_CREATE`). */
  get autoCreate(): boolean {
    return this.deps.provider.config.autoCreate;
  }

  /**
   * Where signing out of a single sign-on session sends the browser: the provider's end-session
   * URL with `TRANSCODA_OIDC_LOGOUT=idp`, else (or when the provider has none) null, and the
   * Transcoda session alone ends.
   */
  async signOutUrl(): Promise<URL | null> {
    if (this.deps.provider.config.logout !== 'idp') return null;
    return this.deps.provider.endSessionUrl();
  }

  /**
   * A new sign-in: the provider URL to send the browser to, and the binding value for its
   * `tcd_oidc` cookie. `userId` is the signed-in account for `link`; `linkToken` the invite link's
   * secret for `invite`, kept here until the callback uses the link up. Throws `OidcFlowError` when
   * the provider can't be reached.
   */
  async start(input: {
    intent: SsoIntent;
    returnTo: string | null;
    userId: string | null;
    linkToken?: string | null;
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
      linkToken: input.intent === 'invite' ? (input.linkToken ?? null) : null,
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
    let signIn: Awaited<ReturnType<OidcProvider['finish']>>;
    try {
      signIn = await this.deps.provider.finish(input.query, {
        state,
        nonce: pending.nonce,
        codeVerifier: pending.codeVerifier,
      });
    } catch (err) {
      if (err instanceof OidcFlowError) return fail(err.code);
      throw err;
    }
    const identity: OidcIdentity = { issuer: signIn.issuer, subject: signIn.subject };
    const { db } = this.deps;
    const { roleMap, autoCreate } = this.deps.provider.config;
    const now = this.deps.now();
    if (pending.intent === 'link') {
      const userId = pending.userId as string;
      const account = findAccount(db, userId);
      if (account === null || account.disabledAt !== null) return fail('disabled', account?.user);
      if (linkIdentity(db, userId, identity, now) === 'taken') return fail('taken', account.user);
      touchOidcIdentity(db, userId, now);
      return { ok: true, intent: 'link', user: account.user, returnTo: pending.returnTo, identity };
    }
    if (pending.intent === 'invite') {
      if (pending.linkToken === null) return fail('link_invalid');
      const used = useSsoLink(db, {
        token: pending.linkToken,
        identity,
        groups: signIn.claims.groups,
        roleMap,
        now,
      });
      if (!used.ok) return fail(used.code);
      touchOidcIdentity(db, used.user.id, now);
      return {
        ok: true,
        intent: 'invite',
        user: used.user,
        returnTo: pending.returnTo,
        kind: used.kind,
        revokeTokens: used.revokeTokens,
        tokensRevoked: used.tokensRevoked,
        sync: used.sync,
      };
    }
    const resolved = resolveSignIn(db, identity);
    if ('code' in resolved) {
      if (resolved.code !== 'no_account' || !autoCreate || roleMap === null) {
        return fail(resolved.code, resolved.user);
      }
      const created = createAtFirstSignIn(db, { identity, claims: signIn.claims, roleMap, now });
      if (!created.ok) return fail(created.code);
      touchOidcIdentity(db, created.user.id, now);
      const { role } = created.user;
      return {
        ok: true,
        intent: 'signin',
        user: created.user,
        returnTo: pending.returnTo,
        created: true,
        sync: { kind: 'same', role },
      };
    }
    const sync = syncRole(db, resolved.user.id, signIn.claims.groups, roleMap);
    if (sync.kind === 'no_role') return fail('no_role', resolved.user);
    touchOidcIdentity(db, resolved.user.id, now);
    const user = findAccount(db, resolved.user.id)?.user ?? resolved.user;
    return {
      ok: true,
      intent: 'signin',
      user,
      returnTo: pending.returnTo,
      created: false,
      sync,
    };
  }
}
