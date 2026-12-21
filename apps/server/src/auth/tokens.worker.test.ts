import { describe, expect, it } from 'vitest';
import { createUser } from '../db/repos/users.ts';
import { insertWorker } from '../db/repos/workers.ts';
import { createTestDb } from '../db/testing.ts';
import { TokenService } from './tokens.ts';

/** An admin, the token service, and a worker "Attic" the admin added, with its token. */
function setup() {
  const db = createTestDb();
  let t = new Date('2026-01-01T00:00:00.000Z');
  const clock = {
    advance(ms: number) {
      t = new Date(t.getTime() + ms);
    },
  };
  const admin = createUser(db, { username: 'admin', passwordHash: 'h', role: 'admin' }, t);
  const svc = new TokenService(db, () => t);
  const issued = svc.createForWorker(admin.id, 'Attic');
  const createdAt = t.toISOString();
  insertWorker(db, { id: 'k1', name: 'Attic', tokenId: issued.id, createdAt, createdBy: admin.id });
  return { db, svc, admin, issued, clock };
}

describe("a worker's token", () => {
  it('holds the worker scope alone and finds its worker', () => {
    const { db, svc, issued } = setup();
    expect(issued.token).toMatch(/^tcd_[A-Za-z0-9_-]{43}$/);
    expect(db.prepare('SELECT name, scopes FROM api_tokens').get()).toEqual({
      name: 'Worker: Attic',
      scopes: '["worker"]',
    });
    expect(svc.authenticateWorker(issued.token)).toMatchObject({
      tokenId: issued.id,
      worker: { id: 'k1', name: 'Attic', enabled: true },
    });
  });

  it('is no token at all to authenticate and recheck, so no procedure, MCP or metrics door takes it', () => {
    const { svc, issued } = setup();
    expect(svc.authenticate(issued.token)).toBeNull();
    expect(svc.recheck(issued.id)).toBeNull();
  });

  it('is not on the API tokens page, and the page cannot revoke it', () => {
    const { svc, admin, issued } = setup();
    const own = svc.create(admin.id, { name: 'ci', scopes: ['read'] });
    expect(svc.list(admin.id).map((x) => x.id)).toEqual([own.id]);
    expect(svc.revoke(admin.id, issued.id)).toBe(false);
    expect(svc.authenticateWorker(issued.token)).not.toBeNull();
  });

  it('stops when it is revoked or expired, or its worker is gone', () => {
    const revoked = setup();
    revoked.db.prepare('UPDATE api_tokens SET revoked_at = ?').run('2026-01-01T00:00:00.000Z');
    expect(revoked.svc.authenticateWorker(revoked.issued.token)).toBeNull();

    const expired = setup();
    expired.db.prepare('UPDATE api_tokens SET expires_at = ?').run('2026-01-01T00:00:01.000Z');
    expired.clock.advance(1000);
    expect(expired.svc.authenticateWorker(expired.issued.token)).toBeNull();

    const removed = setup();
    removed.db.prepare('DELETE FROM workers').run();
    expect(removed.svc.authenticateWorker(removed.issued.token)).toBeNull();
  });

  it('stops when the admin who added the worker may no longer manage workers', () => {
    const demoted = setup();
    demoted.db.prepare(`UPDATE users SET role = 'editor'`).run();
    expect(demoted.svc.authenticateWorker(demoted.issued.token)).toBeNull();

    const disabled = setup();
    disabled.db.prepare('UPDATE users SET disabled_at = ?').run('2026-01-01T00:00:00.000Z');
    expect(disabled.svc.authenticateWorker(disabled.issued.token)).toBeNull();
  });

  it('a disabled worker is still found: the worker routes decide what it may do', () => {
    const { db, svc, issued } = setup();
    db.prepare('UPDATE workers SET enabled = 0').run();
    expect(svc.authenticateWorker(issued.token)?.worker.enabled).toBe(false);
  });

  it('no other token is a worker token, even bound to a worker or holding the scope beside others', () => {
    const { db, svc, admin } = setup();
    const plain = svc.create(admin.id, { name: 'ci', scopes: ['read'] });
    insertWorker(db, {
      id: 'k2',
      name: 'Cellar',
      tokenId: plain.id,
      createdAt: '2026-01-01T00:00:00.000Z',
      createdBy: admin.id,
    });
    expect(svc.authenticateWorker(plain.token)).toBeNull();
    db.prepare('UPDATE api_tokens SET scopes = ? WHERE id = ?').run('["worker","read"]', plain.id);
    expect(svc.authenticateWorker(plain.token)).toBeNull();
    // And with the worker scope it is no longer an API token either.
    expect(svc.authenticate(plain.token)).toBeNull();
    expect(svc.authenticateWorker('tcd_nope')).toBeNull();
  });
});
