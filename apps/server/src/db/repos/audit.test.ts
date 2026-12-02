import type { AuditActor } from '@transcoda/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../open.ts';
import { createTestDb } from '../testing.ts';
import {
  type AuditRecord,
  insertAuditEntry,
  listAuditActors,
  listAuditEntries,
  pruneAuditEntries,
} from './audit.ts';

const robin: AuditActor = {
  kind: 'user',
  userId: 'u1',
  name: 'robin',
  tokenId: null,
  tokenName: null,
};
const bot: AuditActor = {
  kind: 'token',
  userId: 'u1',
  name: 'robin',
  tokenId: 't1',
  tokenName: 'nightly agent',
};
const nobody: AuditActor = {
  kind: 'anonymous',
  userId: null,
  name: null,
  tokenId: null,
  tokenName: null,
};

const entry = (over: Partial<AuditRecord>): AuditRecord => ({
  at: '2026-11-01T10:00:00.000Z',
  action: 'workflow.saved',
  actor: robin,
  via: 'session',
  ip: '192.0.2.10',
  target: { kind: 'workflow', id: 'w1', name: 'Shrink movies' },
  details: { version: 3 },
  ...over,
});

let db: Database;
beforeEach(() => {
  db = createTestDb();
});

describe('audit repository', () => {
  it('stores an entry and reads it back as written', () => {
    const id = insertAuditEntry(db, entry({ details: { version: 3, fields: ['a', 'b'] } }));
    const { entries, nextCursor } = listAuditEntries(db, { limit: 10 });
    expect(nextCursor).toBeNull();
    expect(entries).toEqual([
      {
        id,
        at: '2026-11-01T10:00:00.000Z',
        action: 'workflow.saved',
        actor: robin,
        via: 'session',
        ip: '192.0.2.10',
        target: { kind: 'workflow', id: 'w1', name: 'Shrink movies' },
        details: { version: 3, fields: ['a', 'b'] },
      },
    ]);
  });

  it('pages newest first with a keyset cursor', () => {
    const ids = [1, 2, 3, 4, 5].map((n) =>
      insertAuditEntry(db, entry({ at: `2026-11-0${n}T00:00:00.000Z` })),
    );
    const first = listAuditEntries(db, { limit: 2 });
    expect(first.entries.map((e) => e.id)).toEqual([ids[4], ids[3]]);
    const second = listAuditEntries(db, { limit: 2, before: first.nextCursor ?? 0 });
    expect(second.entries.map((e) => e.id)).toEqual([ids[2], ids[1]]);
    const last = listAuditEntries(db, { limit: 2, before: second.nextCursor ?? 0 });
    expect(last.entries.map((e) => e.id)).toEqual([ids[0]]);
    expect(last.nextCursor).toBeNull();
  });

  it('filters by action, area, actor and time', () => {
    insertAuditEntry(db, entry({ action: 'auth.signed_in', target: null }));
    insertAuditEntry(db, entry({ action: 'workflow.saved', actor: bot, via: 'mcp' }));
    insertAuditEntry(
      db,
      entry({ action: 'workflow.created', at: '2026-11-03T00:00:00.000Z', actor: bot }),
    );
    insertAuditEntry(db, entry({ action: 'auth.sign_in_failed', actor: nobody, target: null }));
    const actions = (q: Parameters<typeof listAuditEntries>[1]) =>
      listAuditEntries(db, q).entries.map((e) => e.action);

    expect(actions({ limit: 10, action: 'workflow.saved' })).toEqual(['workflow.saved']);
    expect(actions({ limit: 10, area: 'workflow' })).toEqual([
      'workflow.created',
      'workflow.saved',
    ]);
    expect(actions({ limit: 10, area: 'auth' })).toEqual(['auth.sign_in_failed', 'auth.signed_in']);
    expect(actions({ limit: 10, actor: 'token:t1' })).toEqual([
      'workflow.created',
      'workflow.saved',
    ]);
    expect(actions({ limit: 10, actor: 'user:u1' })).toEqual(['auth.signed_in']);
    expect(actions({ limit: 10, actor: 'anonymous' })).toEqual(['auth.sign_in_failed']);
    expect(actions({ limit: 10, since: '2026-11-02T00:00:00Z' })).toEqual(['workflow.created']);
    expect(actions({ limit: 10, until: '2026-11-02T00:00:00+01:00' })).toEqual([
      'auth.sign_in_failed',
      'workflow.saved',
      'auth.signed_in',
    ]);
  });

  it('lists each actor once, most recent first, named as in their latest entry', () => {
    insertAuditEntry(db, entry({ actor: robin }));
    insertAuditEntry(db, entry({ actor: bot }));
    insertAuditEntry(db, entry({ actor: nobody }));
    insertAuditEntry(db, entry({ actor: { ...bot, tokenName: 'renamed agent' } }));
    expect(listAuditActors(db)).toEqual([
      { key: 'token:t1', kind: 'token', label: 'renamed agent' },
      { key: 'anonymous', kind: 'anonymous', label: 'Not signed in' },
      { key: 'user:u1', kind: 'user', label: 'robin' },
    ]);
  });

  it('prunes entries from before the cutoff and nothing else', () => {
    insertAuditEntry(db, entry({ at: '2026-01-01T00:00:00.000Z' }));
    insertAuditEntry(db, entry({ at: '2026-06-01T00:00:00.000Z' }));
    expect(pruneAuditEntries(db, new Date('2026-03-01T00:00:00.000Z'))).toBe(1);
    expect(listAuditEntries(db, { limit: 10 }).entries.map((e) => e.at)).toEqual([
      '2026-06-01T00:00:00.000Z',
    ]);
  });

  it('skips a row whose action this build does not know, and never lets a row be changed', () => {
    insertAuditEntry(db, entry({}));
    db.prepare(
      `INSERT INTO audit_log (at, action, actor_kind) VALUES ('2026-11-02T00:00:00.000Z', 'future.thing', 'system')`,
    ).run();
    expect(listAuditEntries(db, { limit: 10 }).entries.map((e) => e.action)).toEqual([
      'workflow.saved',
    ]);
    expect(() => db.prepare(`UPDATE audit_log SET ip = '198.51.100.1'`).run()).toThrow(
      /append-only/,
    );
  });
});
