import { describe, expect, it } from 'vitest';
import { isLoopbackHost, type OidcEnv, parseOidcConfig, parseRoleMap } from './oidc-config.ts';

const env = (over: Partial<OidcEnv>): OidcEnv => ({
  issuer: 'https://sso.example.com',
  clientId: 'transcoda',
  clientSecret: undefined,
  clientSecretFile: undefined,
  name: undefined,
  scopes: undefined,
  groupsClaim: undefined,
  roleMap: undefined,
  autoCreate: undefined,
  logout: undefined,
  sessionDays: undefined,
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

describe('roles from groups', () => {
  it('reads the groups claim, defaulting to groups', () => {
    expect(parseOidcConfig(env({}), noFile)?.groupsClaim).toBe('groups');
    expect(
      parseOidcConfig(env({ groupsClaim: ' https://example.com/groups ' }), noFile),
    ).toMatchObject({ groupsClaim: 'https://example.com/groups' });
    expect(() => parseOidcConfig(env({ groupsClaim: 'a b' }), noFile)).toThrow(/GROUPS_CLAIM/);
  });

  it('keeps roles manual and accounts invite-only by default', () => {
    expect(parseOidcConfig(env({}), noFile)).toMatchObject({ roleMap: null, autoCreate: false });
  });

  it('makes accounts at first sign-in only with a role map', () => {
    expect(() => parseOidcConfig(env({ autoCreate: 'true' }), noFile)).toThrow(
      'TRANSCODA_OIDC_AUTO_CREATE needs TRANSCODA_OIDC_ROLE_MAP',
    );
    expect(
      parseOidcConfig(env({ autoCreate: 'TRUE', roleMap: 'viewer=all' }), noFile)?.autoCreate,
    ).toBe(true);
    expect(parseOidcConfig(env({ autoCreate: 'false' }), noFile)?.autoCreate).toBe(false);
    expect(() => parseOidcConfig(env({ autoCreate: 'yes' }), noFile)).toThrow(/AUTO_CREATE/);
  });

  it('parses the role map', () => {
    expect(
      parseRoleMap(' admin = tc-admins ; Editor=tc-editors, media ,tc-editors;viewer=everyone; '),
    ).toEqual({
      admin: ['tc-admins'],
      editor: ['tc-editors', 'media'],
      viewer: ['everyone'],
    });
    // Group names are kept as the provider sends them: case and inner spaces count.
    expect(parseRoleMap('operator=/Home/Media Team')).toEqual({ operator: ['/Home/Media Team'] });
  });

  it.each([
    ['', /names no role/],
    [';;', /names no role/],
    ['tc-admins', /role=group/],
    ['=tc-admins', /role=group/],
    ['owner=tc-admins', /unknown role/],
    ['admin=a;admin=b', /admin twice/],
    ['viewer=', /gives viewer no group/],
    ['viewer= , ', /gives viewer no group/],
    [`viewer=${'g'.repeat(257)}`, /too long/],
  ])('refuses %j', (value, why) => {
    expect(() => parseRoleMap(value)).toThrow(why);
  });
});

describe('signing out and session lifetime', () => {
  it('signs out locally and keeps a session 7 days by default', () => {
    expect(parseOidcConfig(env({}), noFile)).toMatchObject({ logout: 'local', sessionDays: 7 });
  });

  it('reads the logout mode', () => {
    expect(parseOidcConfig(env({ logout: ' IDP ' }), noFile)?.logout).toBe('idp');
    expect(parseOidcConfig(env({ logout: 'local' }), noFile)?.logout).toBe('local');
    for (const bad of ['provider', 'both', 'true']) {
      expect(() => parseOidcConfig(env({ logout: bad }), noFile)).toThrow(
        'TRANSCODA_OIDC_LOGOUT must be local or idp',
      );
    }
  });

  it('takes 1 to 30 whole days', () => {
    expect(parseOidcConfig(env({ sessionDays: '1' }), noFile)?.sessionDays).toBe(1);
    expect(parseOidcConfig(env({ sessionDays: ' 30 ' }), noFile)?.sessionDays).toBe(30);
    for (const bad of ['0', '31', '1.5', '-2', '7d', 'week', '1e1', '0x7']) {
      expect(() => parseOidcConfig(env({ sessionDays: bad }), noFile)).toThrow(
        /TRANSCODA_OIDC_SESSION_DAYS must be a whole number of days from 1 to 30/,
      );
    }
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
