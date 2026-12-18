import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setSetting } from '../db/repos/settings.ts';
import { createTestDb } from '../db/testing.ts';
import type { Logger } from '../platform/logger.ts';
import { AuditService, tokenActor, userActor } from './audit.ts';

const DAY = 24 * 60 * 60 * 1000;
const START = new Date('2026-11-01T12:00:00.000Z');

function setup() {
  const db = createTestDb();
  let now = START.getTime();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } satisfies Logger;
  const audit = new AuditService({ db, now: () => new Date(now), log });
  return { db, log, audit, advance: (ms: number) => (now += ms) };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

const robin = { id: 'u1', username: 'robin' };

describe('AuditService', () => {
  it('records an entry with the time, and writes one structured log line without details', () => {
    t.audit.record({
      action: 'workflow.saved',
      actor: tokenActor(robin, { id: 't1', name: 'nightly agent' }),
      via: 'mcp',
      ip: '192.0.2.10',
      target: { kind: 'workflow', id: 'w1', name: 'Shrink movies' },
      details: { version: 4 },
    });
    const { entries } = t.audit.list({ limit: 10 });
    expect(entries).toMatchObject([
      {
        at: START.toISOString(),
        action: 'workflow.saved',
        actor: { kind: 'token', name: 'robin', tokenName: 'nightly agent' },
        via: 'mcp',
        details: { version: 4 },
      },
    ]);
    expect(t.log.info).toHaveBeenCalledWith({
      msg: 'audit',
      action: 'workflow.saved',
      actor: 'token',
      user: 'robin',
      token: 'nightly agent',
      via: 'mcp',
      ip: '192.0.2.10',
      target: 'workflow',
      targetId: 'w1',
      targetName: 'Shrink movies',
    });
  });

  it('never fails the action: a write that fails is logged as a warning', () => {
    t.db.close();
    expect(() =>
      t.audit.record({ action: 'auth.signed_out', actor: userActor(robin), via: null, ip: null }),
    ).not.toThrow();
    expect(t.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'audit entry not stored', action: 'auth.signed_out' }),
    );
  });

  it('keeps entries 180 days by default, or as long as audit.retentionDays says', () => {
    expect(t.audit.retentionDays()).toBe(180);
    setSetting(t.db, 'audit.retentionDays', 30, START);
    expect(t.audit.retentionDays()).toBe(30);
    // A row out of bounds reads as the default.
    setSetting(t.db, 'audit.retentionDays', 0, START);
    expect(t.audit.retentionDays()).toBe(180);
  });

  it('prunes what is older than the retention, and lists the retention with the page', () => {
    const at = (action: 'auth.signed_in' | 'auth.signed_out') =>
      t.audit.record({ action, actor: userActor(robin), via: 'session', ip: null });
    at('auth.signed_in');
    t.advance(20 * DAY);
    at('auth.signed_out');
    setSetting(t.db, 'audit.retentionDays', 10, START);
    expect(t.audit.prune()).toBe(1);
    const out = t.audit.list({ limit: 10 });
    expect(out.entries.map((e) => e.action)).toEqual(['auth.signed_out']);
    expect(out.retentionDays).toBe(10);
    expect(out.actors).toEqual([{ key: 'user:u1', kind: 'user', label: 'robin' }]);
    expect(t.log.info).toHaveBeenCalledWith({ msg: 'audit log pruned', removed: 1 });
  });
});
