// An OpenID Connect provider on loopback for the single sign-on browser flow (6-sso.e2e.ts):
// discovery, signing keys, a sign-in page, a token endpoint and RP-initiated logout. It knows one
// person, kai, in the tc-admins group, and keeps a provider session in a cookie, so a test can see
// whether signing out of Transcoda ended it. Nothing reaches the network; only node: modules.
// e2e/server.mjs runs it as TypeScript through Node's type stripping: erasable syntax only.
import crypto from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export const ISSUER_PORT = Number(process.env.E2E_ISSUER_PORT ?? 4175);
export const ISSUER = `http://127.0.0.1:${ISSUER_PORT}`;
export const CLIENT_ID = 'transcoda-e2e';
export const CLIENT_SECRET = 'e2e-client-secret-not-secret';
/** The one person: an invented name and subject. */
const PERSON = { sub: 'e2e-kai', preferred_username: 'kai', groups: ['tc-admins'] };
const SESSION_COOKIE = 'example_sso';

/**
 * The two Transcoda servers e2e/server.mjs starts for the single sign-on flow, by what signing out
 * does there (`TRANSCODA_OIDC_LOGOUT`).
 */
export const SSO_SERVERS = {
  idp: Number(process.env.E2E_SSO_IDP_PORT ?? 4176),
  local: Number(process.env.E2E_SSO_LOCAL_PORT ?? 4177),
} as const;

interface AuthRequest {
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}
type Headers = Record<string, string>;

/**
 * Starts the provider. `servers` are the Transcoda public URLs it serves: only their callback and
 * sign-in page are accepted as redirect URIs, as a real provider's registered ones.
 */
export function startFakeIssuer(servers: readonly string[]): Server {
  const redirectUris = new Set(servers.map((s) => `${s}/api/auth/oidc/callback`));
  const postLogoutUris = new Set(servers.map((s) => `${s}/login`));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' };
  /** Authorization requests waiting for "Continue", and codes waiting for the token endpoint. */
  const pending = new Map<string, AuthRequest>();
  const codes = new Map<string, AuthRequest>();
  /** Provider sessions, by their cookie. */
  const sessions = new Set<string>();

  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  function idToken(claims: Record<string, unknown>): string {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'RS256', kid: 'e2e', typ: 'JWT' });
    const body = b64({ ...claims, iat: now, exp: now + 300 });
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), privateKey);
    return `${head}.${body}.${sig.toString('base64url')}`;
  }

  const send = (res: ServerResponse, status: number, body: string, headers: Headers = {}) => {
    res.writeHead(status, { 'cache-control': 'no-store', ...headers });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, value: unknown) =>
    send(res, status, JSON.stringify(value), { 'content-type': 'application/json' });
  const redirect = (res: ServerResponse, to: string, headers: Headers = {}) =>
    send(res, 302, '', { location: to, ...headers });
  const page = (res: ServerResponse, title: string, inner: string) =>
    send(
      res,
      200,
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>` +
        `<body><main><h1>Example SSO</h1>${inner}</main></body></html>`,
      { 'content-type': 'text/html; charset=utf-8' },
    );
  const sessionOf = (req: IncomingMessage): string | null => {
    const value = new RegExp(`(?:^|; )${SESSION_COOKIE}=([^;]+)`).exec(
      req.headers.cookie ?? '',
    )?.[1];
    return value !== undefined && sessions.has(value) ? value : null;
  };

  /** Back to Transcoda's callback with a new code for this request. */
  function approve(res: ServerResponse, request: AuthRequest, headers: Headers = {}): void {
    const code = crypto.randomBytes(16).toString('base64url');
    codes.set(code, request);
    const to = new URL(request.redirectUri);
    to.search = new URLSearchParams({ code, state: request.state, iss: ISSUER }).toString();
    redirect(res, to.href, headers);
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const [id = '', secret = ''] = Buffer.from(basic, 'base64')
      .toString()
      .split(':')
      .map((p: string) => decodeURIComponent(p.replace(/\+/g, ' ')));
    if (id !== CLIENT_ID || secret !== CLIENT_SECRET) {
      return json(res, 401, { error: 'invalid_client' });
    }
    const request = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const verifier = crypto
      .createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    if (
      !request ||
      form.get('grant_type') !== 'authorization_code' ||
      form.get('redirect_uri') !== request.redirectUri ||
      verifier !== request.codeChallenge
    ) {
      return json(res, 400, { error: 'invalid_grant' });
    }
    return json(res, 200, {
      access_token: crypto.randomBytes(16).toString('base64url'),
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken({ iss: ISSUER, aud: CLIENT_ID, nonce: request.nonce, ...PERSON }),
    });
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', ISSUER);
    const q = url.searchParams;
    switch (url.pathname) {
      case '/.well-known/openid-configuration':
        return json(res, 200, {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          end_session_endpoint: `${ISSUER}/logout`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
          authorization_response_iss_parameter_supported: true,
        });
      case '/jwks':
        return json(res, 200, { keys: [jwk] });
      case '/authorize': {
        const redirectUri = q.get('redirect_uri') ?? '';
        if (
          q.get('client_id') !== CLIENT_ID ||
          !redirectUris.has(redirectUri) ||
          q.get('response_type') !== 'code' ||
          q.get('code_challenge_method') !== 'S256'
        ) {
          return send(res, 400, 'invalid authorization request');
        }
        const request: AuthRequest = {
          redirectUri,
          state: q.get('state') ?? '',
          nonce: q.get('nonce') ?? '',
          codeChallenge: q.get('code_challenge') ?? '',
        };
        // Signed in here already: straight back, as a real provider does.
        if (sessionOf(req)) return approve(res, request);
        const id = crypto.randomBytes(16).toString('base64url');
        pending.set(id, request);
        return page(
          res,
          'Sign in to Example SSO',
          `<p>Sign in to continue to Transcoda.</p><a href="/approve?id=${id}">Continue as ${PERSON.preferred_username}</a>`,
        );
      }
      case '/approve': {
        const request = pending.get(q.get('id') ?? '');
        pending.delete(q.get('id') ?? '');
        if (!request) return send(res, 400, 'unknown request');
        const session = crypto.randomBytes(16).toString('base64url');
        sessions.add(session);
        return approve(res, request, {
          'set-cookie': `${SESSION_COOKIE}=${session}; Path=/; HttpOnly; SameSite=Lax`,
        });
      }
      case '/token':
        if (req.method !== 'POST') return send(res, 405, '');
        return void token(req, res);
      case '/logout': {
        const back = q.get('post_logout_redirect_uri') ?? '';
        if (q.get('client_id') !== CLIENT_ID || !postLogoutUris.has(back)) {
          return send(res, 400, 'invalid logout request');
        }
        const session = sessionOf(req);
        if (session) sessions.delete(session);
        return redirect(res, back, {
          'set-cookie': `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`,
        });
      }
      default:
        return send(res, 404, 'not found');
    }
  });
  server.listen(ISSUER_PORT, '127.0.0.1');
  return server;
}
