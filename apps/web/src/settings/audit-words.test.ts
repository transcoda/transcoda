import type { AuditEntry } from '@transcoda/contract';
import { AUDIT_ACTIONS, AUDIT_AREAS } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTION_WORDS,
  AUDIT_AREA_WORDS,
  detailText,
  targetText,
  whoText,
} from './audit-words.ts';

const entry = (over: Partial<AuditEntry>): AuditEntry => ({
  id: 1,
  at: '2026-11-01T10:00:00.000Z',
  action: 'workflow.saved',
  actor: { kind: 'user', userId: 'u1', name: 'robin', tokenId: null, tokenName: null },
  via: 'session',
  ip: '192.0.2.10',
  target: { kind: 'workflow', id: 'w1', name: 'Shrink movies' },
  details: {},
  ...over,
});

describe('audit words', () => {
  it('words every action and area in sentence case', () => {
    // Capitals only at the start and in API and MCP.
    for (const a of AUDIT_ACTIONS) {
      expect(AUDIT_ACTION_WORDS[a].replace(/\bAPI\b|\bMCP\b/g, '')).toMatch(/^[A-Z][^A-Z]*$/);
    }
    for (const a of AUDIT_AREAS) expect(AUDIT_AREA_WORDS[a]).toMatch(/^[A-Z]/);
  });

  it('names who: a person, a token and its user, a failed sign-in', () => {
    expect(whoText(entry({}).actor)).toEqual({ name: 'robin', sub: null });
    expect(
      whoText({ kind: 'token', userId: 'u1', name: 'robin', tokenId: 't', tokenName: 'agent' }),
    ).toEqual({ name: 'agent', sub: 'API token of robin' });
    expect(
      whoText({ kind: 'anonymous', userId: 'u1', name: 'robin', tokenId: null, tokenName: null }),
    ).toEqual({ name: 'Not signed in', sub: 'as robin' });
  });

  it('says what it was on, and the details that matter for each action', () => {
    expect(targetText(entry({}))).toEqual({ kind: 'Workflow', name: 'Shrink movies' });
    expect(targetText(entry({ target: null }))).toBeNull();
    expect(detailText(entry({ details: { version: 4, baseVersion: 3 } }))).toBe('v4');
    expect(
      detailText(entry({ action: 'token.created', details: { scopes: ['read', 'plan'] } })),
    ).toBe('Scopes: read, plan');
    expect(
      detailText(entry({ action: 'plugin.updated', details: { from: '1.0.0', version: '1.1.0' } })),
    ).toBe('1.0.0 → 1.1.0');
    expect(
      detailText(entry({ action: 'plugin.settings_changed', details: { fields: ['apiKey'] } })),
    ).toBe('Changed: apiKey');
    expect(
      detailText(entry({ action: 'recycle.emptied', details: { removed: 3, bytes: 2_500_000 } })),
    ).toBe('3 files, 2.50 MB');
    expect(
      detailText(
        entry({ action: 'settings.changed', details: { theme: 'dark', serverName: null } }),
      ),
    ).toBe('theme: dark · serverName: none');
    expect(detailText(entry({ action: 'auth.signed_in' }))).toBeNull();
  });

  it('words the account actions: the role, the link kind, the role change, a CLI reset', () => {
    const user = { kind: 'user', id: 'u2', name: 'sam' };
    expect(targetText(entry({ action: 'user.disabled', target: user }))).toEqual({
      kind: 'Account',
      name: 'sam',
    });
    expect(AUDIT_AREA_WORDS.user).toBe('Users');
    expect(detailText(entry({ action: 'user.invited', details: { role: 'operator' } }))).toBe(
      'Role: Operator',
    );
    expect(detailText(entry({ action: 'user.link_issued', details: { kind: 'invite' } }))).toBe(
      'Invite',
    );
    expect(detailText(entry({ action: 'user.link_issued', details: { kind: 'reset' } }))).toBe(
      'Password reset',
    );
    expect(
      detailText(entry({ action: 'user.role_changed', details: { from: 'viewer', to: 'editor' } })),
    ).toBe('Viewer → Editor');
    expect(
      detailText(entry({ action: 'user.role_changed', details: { from: 'gone', to: 'admin' } })),
    ).toBe('gone → Admin');
    // Single sign-on: links, accounts at first sign-in, roles from groups.
    expect(
      detailText(entry({ action: 'user.invited', details: { role: 'viewer', method: 'sso' } })),
    ).toBe('Role: Viewer, single sign-on');
    expect(
      detailText(entry({ action: 'user.link_issued', details: { kind: 'reset', method: 'sso' } })),
    ).toBe('Single sign-on');
    expect(detailText(entry({ action: 'user.created_via_sso', details: { role: 'editor' } }))).toBe(
      'Role: Editor',
    );
    expect(
      detailText(
        entry({ action: 'user.role_synced', details: { from: 'viewer', to: 'operator' } }),
      ),
    ).toBe('Viewer → Operator');
    expect(
      detailText(
        entry({
          action: 'user.role_synced',
          details: { from: 'admin', to: 'admin', wanted: 'viewer', reason: 'last_admin' },
        }),
      ),
    ).toBe('Kept Admin: the last admin (groups say Viewer)');
    expect(
      detailText(
        entry({ action: 'user.role_source_changed', details: { from: 'manual', to: 'idp' } }),
      ),
    ).toBe('From the identity provider');
    expect(
      detailText(
        entry({ action: 'user.tokens_revoked', details: { count: 2, reason: 'sso_link' } }),
      ),
    ).toBe('2 tokens, with the single sign-on link');
    expect(
      detailText(entry({ action: 'user.reset_via_cli', details: { restoredAdmin: true } })),
    ).toBe('Made an admin');
    expect(
      detailText(entry({ action: 'user.reset_via_cli', details: { restoredAdmin: false } })),
    ).toBeNull();
    expect(detailText(entry({ action: 'user.enabled' }))).toBeNull();
    expect(
      detailText(
        entry({ action: 'user.link_issued', details: { kind: 'reset', revokeTokens: true } }),
      ),
    ).toBe('Password reset, revokes API tokens');
    expect(
      detailText(
        entry({ action: 'user.tokens_revoked', details: { count: 2, reason: 'password_reset' } }),
      ),
    ).toBe('2 tokens, with the password reset');
    expect(
      detailText(
        entry({ action: 'user.tokens_revoked', details: { count: 1, reason: 'reset_via_cli' } }),
      ),
    ).toBe('1 token, from the command line');
  });

  it('says how someone signed in, and why a single sign-on failed', () => {
    expect(detailText(entry({ action: 'auth.signed_in', details: { method: 'oidc' } }))).toBe(
      'With single sign-on',
    );
    expect(detailText(entry({ action: 'auth.signed_in', details: { method: 'local' } }))).toBe(
      'With a password',
    );
    // Entries from before the method was recorded say nothing.
    expect(detailText(entry({ action: 'auth.signed_in' }))).toBeNull();
    expect(detailText(entry({ action: 'auth.sso_failed', details: { code: 'no_account' } }))).toBe(
      'No account is linked',
    );
    expect(detailText(entry({ action: 'auth.sso_failed', details: { code: 'new_code' } }))).toBe(
      'new_code',
    );
  });
});
