import crypto from 'node:crypto';
import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import type { OidcConfig } from '../../platform/oidc-config.ts';
import type { OidcFetch } from './provider.ts';

export const ISSUER = 'https://sso.example.com/realms/home';
export const CLIENT_ID = 'transcoda';
export const CLIENT_SECRET = 'test-client-secret';

export const OIDC_CONFIG: OidcConfig = {
  issuer: ISSUER,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  name: 'Home SSO',
  scopes: ['openid', 'profile', 'email'],
  groupsClaim: 'groups',
  roleMap: null,
  autoCreate: false,
  logout: 'local',
  sessionDays: 7,
};

interface IssuedCode {
  redirectUri: string;
  codeChallenge: string;
  claims: Record<string, unknown>;
  userinfo: Record<string, unknown> | null;
  used: boolean;
}

/** What the person "does" at the provider, and how a test bends the ID token. */
export interface AuthorizeOptions {
  sub?: string;
  /** Claims replacing the ones the request asked for (`nonce`, `aud`, `iss`, ...). */
  claims?: Record<string, unknown>;
  /** The person refuses: the callback gets `error=access_denied`. */
  deny?: boolean;
  /** Claims the userinfo endpoint answers (its `sub` is the token's unless given). */
  userinfo?: Record<string, unknown>;
}

/**
 * An OpenID Connect provider in process, for server tests: discovery, signing keys, and a token
 * endpoint that checks the client's secret, the redirect URI and the PKCE verifier, and hands out
 * each code once. It signs ID tokens (RS256) with `jose`. Nothing reaches the network: the app's
 * provider fetches through `fetch`.
 */
export class FakeIssuer {
  private readonly codes = new Map<string, IssuedCode>();
  private readonly accessTokens = new Map<string, Record<string, unknown>>();
  /** Requests the issuer answered, by path, for tests that count them. */
  readonly requests: string[] = [];
  /** Set false to make discovery fail, as a provider that is down. */
  up = true;
  /** Set false for a provider without RP-initiated logout (no `end_session_endpoint`). */
  endSession = true;

  private constructor(
    private readonly key: CryptoKey,
    private readonly jwk: JWK,
    readonly issuer: string,
  ) {}

  static async create(issuer = ISSUER): Promise<FakeIssuer> {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    return new FakeIssuer(privateKey, jwk, issuer);
  }

  /**
   * The person signs in at the provider for the authorization URL Transcoda sent them to: the
   * query the provider's redirect then brings to the callback.
   */
  authorize(authorizationUrl: string, opts: AuthorizeOptions = {}): URLSearchParams {
    const url = new URL(authorizationUrl);
    const q = url.searchParams;
    const state = q.get('state') ?? '';
    if (opts.deny) {
      return new URLSearchParams({ error: 'access_denied', state, iss: this.issuer });
    }
    const code = crypto.randomBytes(16).toString('base64url');
    this.codes.set(code, {
      redirectUri: q.get('redirect_uri') ?? '',
      codeChallenge: q.get('code_challenge') ?? '',
      used: false,
      userinfo: opts.userinfo ?? null,
      claims: {
        iss: this.issuer,
        sub: opts.sub ?? 'subject-1',
        aud: q.get('client_id'),
        nonce: q.get('nonce'),
        ...opts.claims,
      },
    });
    return new URLSearchParams({ code, state, iss: this.issuer });
  }

  /** The issuer's HTTP side, for `TestAppOptions.oidcFetch`. */
  readonly fetch: OidcFetch = async (url, options) => {
    const request = new Request(url, {
      method: options.method,
      headers: options.headers,
      ...(options.body === undefined || options.body === null
        ? {}
        : { body: options.body as NonNullable<RequestInit['body']> }),
    });
    const path = new URL(request.url).href.slice(this.issuer.replace(/\/$/, '').length);
    this.requests.push(path);
    if (!this.up) return new Response('unavailable', { status: 503 });
    if (path === '/.well-known/openid-configuration') return Response.json(this.metadata());
    if (path === '/jwks') return Response.json({ keys: [this.jwk] });
    if (path === '/token' && request.method === 'POST') return this.token(request);
    if (path === '/userinfo') return this.userinfo(request);
    return new Response('not found', { status: 404 });
  };

  private metadata() {
    const base = this.issuer.replace(/\/$/, '');
    return {
      issuer: this.issuer,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      jwks_uri: `${base}/jwks`,
      userinfo_endpoint: `${base}/userinfo`,
      ...(this.endSession ? { end_session_endpoint: `${base}/logout` } : {}),
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      authorization_response_iss_parameter_supported: true,
    };
  }

  private async token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    const refuse = (error: string) => Response.json({ error }, { status: 400 });
    // HTTP Basic with both parts form-encoded (RFC 6749, 2.3.1).
    const basic = /^Basic (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    const [id = '', secret = ''] = Buffer.from(basic, 'base64')
      .toString()
      .split(':')
      .map((part) => decodeURIComponent(part.replace(/\+/g, ' ')));
    if (id !== CLIENT_ID || secret !== CLIENT_SECRET) {
      return Response.json({ error: 'invalid_client' }, { status: 401 });
    }
    if (form.get('grant_type') !== 'authorization_code') return refuse('unsupported_grant_type');
    const issued = this.codes.get(form.get('code') ?? '');
    if (issued === undefined || issued.used) return refuse('invalid_grant');
    issued.used = true;
    if (form.get('redirect_uri') !== issued.redirectUri) return refuse('invalid_grant');
    const challenge = crypto
      .createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (challenge !== issued.codeChallenge) return refuse('invalid_grant');
    const now = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT({ iat: now, exp: now + 300, ...issued.claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .sign(this.key);
    const accessToken = crypto.randomBytes(16).toString('base64url');
    this.accessTokens.set(accessToken, { sub: issued.claims.sub, ...issued.userinfo });
    return Response.json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken,
    });
  }

  private userinfo(request: Request): Response {
    const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    const claims = this.accessTokens.get(token);
    if (claims === undefined) return Response.json({ error: 'invalid_token' }, { status: 401 });
    return Response.json(claims);
  }
}
