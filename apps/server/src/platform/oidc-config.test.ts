import { describe, expect, it } from 'vitest';
import { isLoopbackHost, type OidcEnv, parseOidcConfig } from './oidc-config.ts';

const env = (over: Partial<OidcEnv>): OidcEnv => ({
  issuer: 'https://sso.example.com',
  clientId: 'transcoda',
  clientSecret: undefined,
  clientSecretFile: undefined,
  name: undefined,
  scopes: undefined,
  ...over,
});
const noFile = () => {
  throw new Error('no file');
};

describe('parseOidcConfig', () => {
  it('allows http only for a provider on this machine', () => {
    for (const issuer of ['http://localhost:9000', 'http://127.0.0.1:9000/', 'http://[::1]:9000']) {
      expect(parseOidcConfig(env({ issuer }), noFile)?.issuer).toBe(issuer);
    }
    for (const issuer of ['http://sso.example.com', 'http://10.0.0.5', 'ftp://sso.example.com']) {
      expect(() => parseOidcConfig(env({ issuer }), noFile)).toThrow(/TRANSCODA_OIDC_ISSUER/);
    }
  });

  it('refuses an issuer with credentials, a query or a fragment', () => {
    for (const issuer of [
      'https://user:pw@sso.example.com',
      'https://sso.example.com/?a=1',
      'https://sso.example.com/#x',
      'not a url',
    ]) {
      expect(() => parseOidcConfig(env({ issuer }), noFile)).toThrow(/TRANSCODA_OIDC_ISSUER/);
    }
  });

  it('keeps the issuer as given: discovery compares it exactly', () => {
    expect(parseOidcConfig(env({ issuer: 'https://sso.example.com/app/' }), noFile)?.issuer).toBe(
      'https://sso.example.com/app/',
    );
  });

  it('reads the secret from a file, trimmed, and never repeats it', () => {
    const read = (path: string) => {
      expect(path).toBe('/run/secrets/oidc');
      return 'from-file\n';
    };
    expect(
      parseOidcConfig(env({ clientSecretFile: '/run/secrets/oidc' }), read)?.clientSecret,
    ).toBe('from-file');
    expect(() => parseOidcConfig(env({ clientSecretFile: 'relative' }), read)).toThrow(/absolute/);
    expect(() => parseOidcConfig(env({ clientSecretFile: '/run/secrets/oidc' }), noFile)).toThrow(
      'TRANSCODA_OIDC_CLIENT_SECRET_FILE could not be read',
    );
    expect(() =>
      parseOidcConfig(env({ clientSecretFile: '/run/secrets/oidc' }), () => '  \n'),
    ).toThrow('TRANSCODA_OIDC_CLIENT_SECRET_FILE is empty');
  });

  it('checks the button name and the scopes', () => {
    expect(parseOidcConfig(env({ name: '  Home SSO ' }), noFile)?.name).toBe('Home SSO');
    expect(() => parseOidcConfig(env({ name: 'x'.repeat(61) }), noFile)).toThrow(/NAME/);
    expect(() => parseOidcConfig(env({ name: 'a\nb' }), noFile)).toThrow(/NAME/);
    expect(parseOidcConfig(env({ scopes: 'openid,email  openid' }), noFile)?.scopes).toEqual([
      'openid',
      'email',
    ]);
    expect(() => parseOidcConfig(env({ scopes: 'openid "x"' }), noFile)).toThrow(/SCOPES/);
  });
});

describe('isLoopbackHost', () => {
  it('knows localhost, 127.0.0.0/8 and ::1', () => {
    expect(
      ['localhost', 'app.localhost', '127.0.0.1', '127.8.0.1', '[::1]', '::1'].map(isLoopbackHost),
    ).toEqual([true, true, true, true, true, true]);
    expect(['10.0.0.1', '128.0.0.1', 'localhost.example.com', '::2'].map(isLoopbackHost)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});
