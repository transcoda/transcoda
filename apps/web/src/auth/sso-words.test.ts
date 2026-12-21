import { SSO_ERROR_CODES } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { ssoErrorText } from './sso-words.ts';

describe('ssoErrorText', () => {
  it('has a sentence for every code, naming the provider where it helps', () => {
    for (const code of SSO_ERROR_CODES) {
      const text = ssoErrorText(code, 'Home SSO');
      expect(text, code).toMatch(/^[A-Z].*\.$/);
    }
    expect(ssoErrorText('denied', 'Home SSO')).toBe('The sign-in was cancelled at Home SSO.');
    expect(ssoErrorText('provider', 'Home SSO')).toMatch(/Home SSO/);
  });
});
