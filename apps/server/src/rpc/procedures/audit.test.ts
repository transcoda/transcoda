import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEntry, AuditListOutput } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import {
  asSession,
  bearer,
  CREDS,
  createToken,
  login,
  type Session,
  send,
} from '../../app/testing/http.ts';

let t: TestApp;
let s: Session;

beforeEach(async () => {
  t = createTestApp({ remoteAddr: '192.0.2.10' });
  s = await login(t);
});
afterEach(async () => {
  await t.close();
});

async function audit(query = '', headers = asSession(s, false)): Promise<AuditListOutput> {
  const res = await send(t, 'GET', `/audit${query}`, { headers });
  expect(res.status).toBe(200);
  return (await res.json()) as AuditListOutput;
}

/** The newest entry of an action. */
async function latest(action: string): Promise<AuditEntry> {
  const [entry] = (await audit(`?action=${action}&limit=1`)).entries;
  if (!entry) throw new Error(`no ${action} entry`);
  return entry;
}

describe('the audit log', () => {
  it('records setup, sign-ins (failed ones with the account only when it exists), the password change and sign-out', async () => {
    expect(await latest('auth.setup')).toMatchObject({
      actor: { kind: 'user', name: 'admin' },
      via: 'session',
      ip: '192.0.2.10',
    });

    t.setRemoteAddr('198.51.100.7');
    const wrong = await send(t, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'not-the-password' },
    });
    expect(wrong.status).toBe(401);
    // A name no account has (a password typed into the name field, say) is never stored.
    await send(t, 'POST', '/auth/login', {
      body: { username: 'hunter2-typed-here', password: 'not-the-password' },
    });
    const failed = (await audit('?action=auth.sign_in_failed')).entries;
    expect(failed.map((e) => e.actor)).toEqual([
      { kind: 'anonymous', userId: null, name: null, tokenId: null, tokenName: null },
      expect.objectContaining({ kind: 'anonymous', name: 'admin' }),
    ]);
    expect(failed[0]?.ip).toBe('198.51.100.7');

    const ok = await send(t, 'POST', '/auth/login', { body: CREDS });
    expect(ok.status).toBe(200);
    expect(await latest('auth.signed_in')).toMatchObject({
      actor: { kind: 'user', name: 'admin' },
      ip: '198.51.100.7',
    });

    const changed = await send(t, 'POST', '/auth/password', {
      body: { currentPassword: CREDS.password, newPassword: 'another-long-passphrase' },
      headers: asSession(s, true),
    });
    expect(changed.status).toBe(200);
    expect(await latest('auth.password_changed')).toMatchObject({
      actor: { kind: 'user', name: 'admin' },
      target: { kind: 'user', name: 'admin' },
    });

    const all = JSON.stringify(await audit('?limit=200'));
    for (const secret of [CREDS.password, 'not-the-password', 'another-long-passphrase']) {
      expect(all).not.toContain(secret);
    }
    expect(all).not.toContain('hunter2-typed-here');

    const auditor = await createToken(t, s, { name: 'auditor', scopes: ['audit:read'] });
    await send(t, 'POST', '/auth/logout', { headers: asSession(s, true) });
    const out = await audit('?action=auth.signed_out', bearer(auditor.token));
    expect(out.entries).toMatchObject([{ actor: { kind: 'user', name: 'admin' }, via: 'session' }]);
  });

  it('records tokens created with their scopes, their first use once, and their revocation; never the token', async () => {
    const created = await createToken(t, s, { name: 'nightly agent', scopes: ['read'] });
    expect(await latest('token.created')).toMatchObject({
      actor: { kind: 'user', name: 'admin' },
      target: { kind: 'token', id: created.id, name: 'nightly agent' },
      details: { scopes: ['read'], expiresAt: null },
    });

    expect((await send(t, 'GET', '/workflows', { headers: bearer(created.token) })).status).toBe(
      200,
    );
    expect((await send(t, 'GET', '/workflows', { headers: bearer(created.token) })).status).toBe(
      200,
    );
    const firstUse = (await audit('?action=token.first_used')).entries;
    expect(firstUse).toHaveLength(1);
    expect(firstUse[0]).toMatchObject({
      actor: { kind: 'token', tokenId: created.id, tokenName: 'nightly agent', name: 'admin' },
      via: 'api',
      ip: '192.0.2.10',
      details: { scopes: ['read'] },
    });

    const revoked = await send(t, 'DELETE', `/tokens/${created.id}`, {
      headers: asSession(s, true),
    });
    expect(revoked.status).toBe(200);
    expect(await latest('token.revoked')).toMatchObject({
      target: { kind: 'token', id: created.id, name: 'nightly agent' },
    });
    expect(JSON.stringify(await audit('?limit=200'))).not.toContain(created.token);
  });

  it('records workflow changes with who made them: a token over the API, a person in a session', async () => {
    const { token, id: tokenId } = await createToken(t, s, {
      name: 'editor bot',
      scopes: ['workflows:write'],
    });
    const res = await send(t, 'POST', '/workflows', {
      body: { name: 'Shrink movies', kind: 'workflow' },
      headers: bearer(token),
    });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(await latest('workflow.created')).toMatchObject({
      actor: { kind: 'token', tokenId, tokenName: 'editor bot' },
      via: 'api',
      target: { kind: 'workflow', id, name: 'Shrink movies' },
    });

    await send(t, 'PATCH', `/workflows/${id}`, {
      body: { name: 'Shrink films' },
      headers: asSession(s, true),
    });
    expect(await latest('workflow.renamed')).toMatchObject({
      actor: { kind: 'user', name: 'admin' },
      via: 'session',
      target: { name: 'Shrink films' },
      details: { from: 'Shrink movies' },
    });

    await send(t, 'DELETE', `/workflows/${id}`, { headers: bearer(token) });
    expect(await latest('workflow.deleted')).toMatchObject({
      target: { kind: 'workflow', id, name: 'Shrink films' },
    });
  });

  it('records settings changes with the fields and their new values', async () => {
    const res = await send(t, 'PATCH', '/settings', {
      body: { recycleRetentionDays: 14, auditRetentionDays: 90 },
      headers: asSession(s, true),
    });
    expect(res.status).toBe(200);
    expect(await latest('settings.changed')).toMatchObject({
      target: null,
      details: { auditRetentionDays: 90, recycleRetentionDays: 14 },
    });
    expect((await audit()).retentionDays).toBe(90);
  });

  it('records libraries added, changed and deleted', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'transcoda-audit-')));
    try {
      const res = await send(t, 'POST', '/libraries', {
        body: { name: 'Harbor Lights', path: root },
        headers: asSession(s, true),
      });
      expect(res.status).toBe(200);
      const { id } = (await res.json()) as { id: string };
      expect(await latest('library.created')).toMatchObject({
        target: { kind: 'library', id, name: 'Harbor Lights' },
        details: { path: root },
      });
      await send(t, 'PATCH', `/libraries/${id}`, {
        body: { verifyFullDecode: true },
        headers: asSession(s, true),
      });
      expect(await latest('library.changed')).toMatchObject({
        details: { fields: ['verifyFullDecode'] },
      });
      await send(t, 'DELETE', `/libraries/${id}`, { headers: asSession(s, true) });
      expect(await latest('library.deleted')).toMatchObject({
        target: { kind: 'library', id, name: 'Harbor Lights' },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('filters by area and actor, and offers the actors', async () => {
    const { token, id } = await createToken(t, s, {
      name: 'editor bot',
      scopes: ['workflows:write'],
    });
    await send(t, 'POST', '/workflows', {
      body: { name: 'Otter and Finch', kind: 'workflow' },
      headers: bearer(token),
    });
    const byToken = await audit(`?actor=token:${id}`);
    expect(byToken.entries.map((e) => e.action)).toEqual(['workflow.created', 'token.first_used']);
    expect(byToken.actors.map((a) => a.label)).toEqual(['editor bot', 'admin']);
    const tokens = await audit('?area=token');
    expect(tokens.entries.map((e) => e.action)).toEqual(['token.first_used', 'token.created']);
  });

  it('needs its own scope: read is not enough, audit:read is', async () => {
    const reader = await createToken(t, s, { name: 'r', scopes: ['read'] });
    const denied = await send(t, 'GET', '/audit', { headers: bearer(reader.token) });
    expect(denied.status).toBe(403);
    const auditor = await createToken(t, s, { name: 'a', scopes: ['audit:read'] });
    const out = await audit('', bearer(auditor.token));
    expect(out.entries.length).toBeGreaterThan(0);
    expect((await send(t, 'GET', '/audit')).status).toBe(401);
  });
});
