import { describe, expect, it } from 'vitest';
import { urlForAudit, viaOf } from './audit.ts';

describe('urlForAudit', () => {
  it('keeps scheme, host and path, never a user, password, query or fragment', () => {
    expect(urlForAudit('https://user:pa55@plugins.example.org:8443/index.json?token=abc#x')).toBe(
      'https://plugins.example.org:8443/index.json',
    );
    expect(urlForAudit('not a url')).toBe('(not a URL)');
  });
});

describe('viaOf', () => {
  const user = {
    id: 'u',
    username: 'robin',
    role: 'admin' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  it('says mcp for an MCP call, api for a token, session otherwise', () => {
    const token = {
      kind: 'token' as const,
      user,
      tokenId: 't',
      tokenName: 'ci',
      scopes: [],
      permissions: [],
    };
    expect(viaOf({ auth: token, via: 'mcp' })).toBe('mcp');
    expect(viaOf({ auth: token })).toBe('api');
    expect(viaOf({ auth: { kind: 'session', user, sessionIdHash: 'h', permissions: [] } })).toBe(
      'session',
    );
    expect(viaOf({ auth: { kind: 'none' } })).toBe('session');
  });
});
