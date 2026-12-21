import { describe, expect, it } from 'vitest';
import { OidcStateStore, type PendingSignIn, STATE_TTL_MS } from './state-store.ts';

const pending = (returnTo = '/'): PendingSignIn => ({
  intent: 'signin',
  bindingHash: 'ab',
  nonce: 'n',
  codeVerifier: 'v',
  returnTo,
  userId: null,
  linkToken: null,
});

function store(max?: number) {
  let t = Date.parse('2026-01-01T00:00:00.000Z');
  const s = new OidcStateStore(() => new Date(t), STATE_TTL_MS, max);
  return {
    s,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('OidcStateStore', () => {
  it('gives a pending sign-in back once', () => {
    const { s } = store();
    s.put('state-1', pending('/jobs'));
    expect(s.take('state-1')?.returnTo).toBe('/jobs');
    expect(s.take('state-1')).toBeNull();
    expect(s.take('state-2')).toBeNull();
  });

  it('forgets a sign-in after 10 minutes, and a late take still uses it up', () => {
    const { s, advance } = store();
    s.put('a', pending());
    s.put('b', pending());
    advance(STATE_TTL_MS - 1);
    expect(s.take('a')).not.toBeNull();
    advance(1);
    expect(s.take('b')).toBeNull();
    expect(s.size()).toBe(0);
  });

  it('holds at most its cap: the oldest goes first, expired ones before that', () => {
    const { s, advance } = store(3);
    s.put('old', pending());
    advance(STATE_TTL_MS);
    s.put('a', pending());
    s.put('b', pending());
    s.put('c', pending());
    expect(s.size()).toBe(3);
    s.put('d', pending());
    expect(s.size()).toBe(3);
    expect(s.take('a')).toBeNull();
    expect(s.take('d')).not.toBeNull();
  });
});
