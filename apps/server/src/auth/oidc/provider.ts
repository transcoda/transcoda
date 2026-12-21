import * as client from 'openid-client';
import type { Logger } from '../../platform/logger.ts';
import { isLoopbackHost, type OidcConfig } from '../../platform/oidc-config.ts';

/** Who signed in at the provider: the ID token's validated `iss` and `sub`, nothing else is trusted for matching. */
export interface OidcIdentity {
  issuer: string;
  subject: string;
}

/** How the provider is reached (default: the global `fetch`). */
export type OidcFetch = client.CustomFetch;

/** The checks a callback is held to, from the sign-in's stored state. */
export interface CallbackChecks {
  state: string;
  nonce: string;
  codeVerifier: string;
}

/** A failure the person sees as one of `SSO_ERROR_CODES`: `denied` at the provider, else `provider`. */
export class OidcFlowError extends Error {
  override readonly name = 'OidcFlowError';
  constructor(
    readonly code: 'denied' | 'provider',
    message: string,
  ) {
    super(message);
  }
}

export interface OidcProviderDeps {
  config: OidcConfig;
  /** `<TRANSCODA_PUBLIC_URL>/api/auth/oidc/callback`: from config only, never from a request's Host. */
  redirectUri: string;
  log: Logger;
  /** The HTTP client for discovery, the token and the signing keys (tests: an in-process issuer). */
  fetch?: OidcFetch;
}

const TIMEOUT_SECONDS = 10;

/**
 * Client authentication at the token endpoint: none for a public client (PKCE alone), else the
 * secret, as HTTP Basic unless the provider only takes it in the body.
 */
function clientAuth(secret: string | null, methods: string[] | undefined): client.ClientAuth {
  if (secret === null) return client.None();
  if (
    methods &&
    !methods.includes('client_secret_basic') &&
    methods.includes('client_secret_post')
  ) {
    return client.ClientSecretPost(secret);
  }
  return client.ClientSecretBasic(secret);
}

/**
 * The one OpenID Connect provider (docs/users.md, "Single sign-on"), through `openid-client`:
 * discovery, PKCE, `state` and `nonce`, the RFC 9207 `iss` check and the ID token's signature,
 * `aud`, `azp`, `exp` and `iat`. Discovery runs at the first sign-in and is kept; a failure is
 * retried at the next one. No token is kept: Transcoda calls no provider API.
 */
export class OidcProvider {
  private configuration: Promise<client.Configuration> | null = null;

  constructor(private readonly deps: OidcProviderDeps) {}

  get name(): string {
    return this.deps.config.name;
  }

  private discover(): Promise<client.Configuration> {
    this.configuration ??= this.runDiscovery().catch((err: unknown) => {
      this.configuration = null;
      throw err;
    });
    return this.configuration;
  }

  private async runDiscovery(): Promise<client.Configuration> {
    const { config, fetch: customFetch } = this.deps;
    const issuer = new URL(config.issuer);
    const insecure = issuer.protocol === 'http:' && isLoopbackHost(issuer.hostname);
    const options: client.DiscoveryRequestOptions = {
      timeout: TIMEOUT_SECONDS,
      ...(insecure ? { execute: [client.allowInsecureRequests] } : {}),
      ...(customFetch ? { [client.customFetch]: customFetch } : {}),
    };
    // Discovery checks that the provider's `issuer` is exactly the configured one.
    const discovered = await client.discovery(
      issuer,
      config.clientId,
      undefined,
      undefined,
      options,
    );
    const server = discovered.serverMetadata();
    const configuration = new client.Configuration(
      server,
      config.clientId,
      config.clientSecret === null ? undefined : config.clientSecret,
      clientAuth(config.clientSecret, server.token_endpoint_auth_methods_supported),
    );
    configuration.timeout = TIMEOUT_SECONDS;
    if (customFetch) configuration[client.customFetch] = customFetch;
    if (insecure) client.allowInsecureRequests(configuration);
    return configuration;
  }

  /** The provider's authorization URL for a new sign-in: the code flow with S256 PKCE. */
  async authorizationUrl(input: {
    state: string;
    nonce: string;
    codeVerifier: string;
  }): Promise<URL> {
    let configuration: client.Configuration;
    try {
      configuration = await this.discover();
    } catch (err) {
      throw this.failure('discovery failed', err);
    }
    return client.buildAuthorizationUrl(configuration, {
      redirect_uri: this.deps.redirectUri,
      response_type: 'code',
      scope: this.deps.config.scopes.join(' '),
      state: input.state,
      nonce: input.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(input.codeVerifier),
      code_challenge_method: 'S256',
    });
  }

  /**
   * Finishes a sign-in from the callback's query: checks the response (`state`, `iss`, an error
   * from the provider), exchanges the code over the back channel with the PKCE verifier, and
   * validates the ID token and its `nonce`. The redirect URI is the configured one; only the
   * query comes from the request.
   */
  async finish(query: URLSearchParams, checks: CallbackChecks): Promise<OidcIdentity> {
    let configuration: client.Configuration;
    try {
      configuration = await this.discover();
    } catch (err) {
      throw this.failure('discovery failed', err);
    }
    const current = new URL(this.deps.redirectUri);
    for (const [key, value] of query) current.searchParams.append(key, value);
    let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
    try {
      tokens = await client.authorizationCodeGrant(configuration, current, {
        expectedState: checks.state,
        expectedNonce: checks.nonce,
        pkceCodeVerifier: checks.codeVerifier,
        idTokenExpected: true,
      });
    } catch (err) {
      if (err instanceof client.AuthorizationResponseError && err.error === 'access_denied') {
        throw this.failure('refused at the provider', err, 'denied');
      }
      throw this.failure('sign-in response refused', err);
    }
    const claims = tokens.claims();
    if (
      !claims ||
      typeof claims.iss !== 'string' ||
      typeof claims.sub !== 'string' ||
      claims.sub === ''
    ) {
      throw this.failure('the ID token has no subject', null);
    }
    return { issuer: claims.iss, subject: claims.sub };
  }

  /**
   * Logs what went wrong (the provider's own error code and text, never a token, code or secret)
   * and returns the error the person sees, which carries a fixed code only.
   */
  private failure(
    what: string,
    err: unknown,
    code: 'denied' | 'provider' = 'provider',
  ): OidcFlowError {
    const detail: Record<string, string> = {};
    if (
      err instanceof client.AuthorizationResponseError ||
      err instanceof client.ResponseBodyError
    ) {
      detail.error = err.error;
      if (err.error_description) detail.errorDescription = err.error_description;
    } else if (err instanceof Error) {
      detail.error = err.name;
      detail.reason = err.message;
      const code = (err as { code?: unknown }).code;
      if (typeof code === 'string') detail.code = code;
    }
    this.deps.log.warn({ msg: `single sign-on: ${what}`, ...detail });
    return new OidcFlowError(code, what);
  }
}
