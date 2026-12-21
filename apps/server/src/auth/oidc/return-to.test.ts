import { describe, expect, it } from 'vitest';
import { safeReturnTo, withSsoParam } from './return-to.ts';

describe('safeReturnTo', () => {
  it('keeps a path on this server, with its query and fragment', () => {
    expect(safeReturnTo('/jobs', '/')).toBe('/jobs');
    expect(safeReturnTo('/jobs/42?tab=log#end', '/')).toBe('/jobs/42?tab=log#end');
    expect(safeReturnTo('/a/../settings', '/')).toBe('/settings');
  });

  it('falls back for anything that could leave this origin', () => {
    for (const bad of [
      undefined,
      null,
      '',
      'jobs',
      'https://evil.example.com/',
      '//evil.example.com/x',
      '/\\evil.example.com',
      '/\\/evil.example.com',
      '\\\\evil.example.com',
      'javascript:alert(1)',
      '/%0d%0aSet-Cookie:x',
      '/a\nb',
      '/a\tb',
      ' /jobs',
      `/${'a'.repeat(600)}`,
    ]) {
      const out = safeReturnTo(bad, '/fallback');
      // Percent-encoded text stays text in a path, which is safe; the rest falls back.
      if (bad === '/%0d%0aSet-Cookie:x') expect(out).toBe('/%0d%0aSet-Cookie:x');
      else expect(out, String(bad)).toBe('/fallback');
    }
  });

  it('never returns into the API', () => {
    expect(safeReturnTo('/api/auth/oidc/start?intent=signin', '/')).toBe('/');
    expect(safeReturnTo('/api/v1/auth/me', '/')).toBe('/');
  });
});

describe('withSsoParam', () => {
  it('sets the code beside an existing query and fragment', () => {
    expect(withSsoParam('/login', 'expired')).toBe('/login?sso=expired');
    expect(withSsoParam('/settings/account?x=1&sso=old#top', 'linked')).toBe(
      '/settings/account?x=1&sso=linked#top',
    );
  });
});
