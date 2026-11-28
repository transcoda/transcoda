import { WhatsNewOutputSchema } from '@transcoda/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import {
  asSession,
  bearer,
  CREDS,
  createToken,
  login,
  secondUser,
  send,
} from '../../app/testing/http.ts';
import { findUserByUsername } from '../../db/repos/users.ts';
import { BUNDLED_CHANGELOG } from '../../system/whats-new.ts';

let t: TestApp | undefined;

afterEach(async () => {
  await t?.close();
  t = undefined;
});

/** The test app runs version 9.9.9: every bundled release is at or below it. */
async function whatsNew(app: TestApp, headers: Record<string, string>) {
  const res = await send(app, 'GET', '/system/whats-new', { headers });
  expect(res.status).toBe(200);
  return WhatsNewOutputSchema.parse(await res.json());
}

function seen(app: TestApp, version: string) {
  const id = findUserByUsername(app.db, CREDS.username)?.id ?? '';
  app.db.prepare('UPDATE users SET seen_version = ? WHERE id = ?').run(version, id);
}

describe('system.whatsNew', () => {
  it('a fresh install shows nothing new, and the bundled notes for About', async () => {
    t = createTestApp();
    const s = await login(t);
    const body = await whatsNew(t, asSession(s, false));
    expect(body.current).toBe('9.9.9');
    expect(body.unseen).toBe(0);
    expect(body.releases.map((r) => r.version)).toEqual(
      BUNDLED_CHANGELOG.slice(0, 5).map((r) => r.version),
    );
    expect(body.changelogUrl).toMatch(/^https:\/\/github\.com\//);
  });

  it('after an update shows every release since the one seen, until marked seen', async () => {
    t = createTestApp();
    const s = await login(t);
    await whatsNew(t, asSession(s, false));
    const oldest = BUNDLED_CHANGELOG.at(-1)?.version ?? '';
    seen(t, oldest);
    const body = await whatsNew(t, asSession(s, false));
    expect(body.unseen).toBe(BUNDLED_CHANGELOG.length - 1);
    expect(body.releases).toHaveLength(BUNDLED_CHANGELOG.length - 1);

    const res = await send(t, 'POST', '/system/whats-new/seen', { headers: asSession(s, true) });
    expect(res.status).toBe(200);
    expect(WhatsNewOutputSchema.parse(await res.json()).unseen).toBe(0);
    expect((await whatsNew(t, asSession(s, false))).unseen).toBe(0);
  });

  it('is per person: marking seen leaves another account as it was', async () => {
    t = createTestApp();
    const s = await login(t);
    seen(t, '0.1.0');
    const other = await secondUser(t);
    expect((await whatsNew(t, asSession(other, false))).unseen).toBe(0);
    await send(t, 'POST', '/system/whats-new/seen', { headers: asSession(other, true) });
    expect((await whatsNew(t, asSession(s, false))).unseen).toBeGreaterThan(0);
  });

  it('a read token may read; marking seen is a session only, with CSRF', async () => {
    t = createTestApp();
    const s = await login(t);
    const { token } = await createToken(t, s, { name: 'r', scopes: ['read'] });
    expect((await send(t, 'GET', '/system/whats-new', { headers: bearer(token) })).status).toBe(
      200,
    );
    expect(
      (await send(t, 'POST', '/system/whats-new/seen', { headers: bearer(token) })).status,
    ).toBe(403);
    expect(
      (await send(t, 'POST', '/system/whats-new/seen', { headers: asSession(s, false) })).status,
    ).toBe(403);
  });

  it('anonymous → 401', async () => {
    t = createTestApp();
    expect((await send(t, 'GET', '/system/whats-new')).status).toBe(401);
    expect((await send(t, 'POST', '/system/whats-new/seen')).status).toBe(401);
  });
});
