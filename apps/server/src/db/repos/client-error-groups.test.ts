import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../open.ts';
import { createTestDb } from '../testing.ts';
import {
  countClientErrorGroup,
  getClientErrorGroup,
  insertClientErrorGroup,
  markClientErrorGroupSent,
} from './client-error-groups.ts';

const A = '2026-03-01T12:00:00.000Z';
const B = '2026-03-02T12:00:00.000Z';
const C = '2026-03-03T12:00:00.000Z';

let db: Database;
beforeEach(() => {
  db = createTestDb();
});
afterEach(() => {
  db.close();
});

describe('client error groups', () => {
  it('insert, count, mark sent; a second insert of a key changes nothing', () => {
    expect(getClientErrorGroup(db, 'k')).toBeNull();
    const row = {
      key: 'k',
      firstSeenAt: A,
      lastSeenAt: A,
      totalCount: 2,
      unsentCount: 0,
      lastSentAt: A,
    };
    insertClientErrorGroup(db, row);
    insertClientErrorGroup(db, { ...row, totalCount: 99, firstSeenAt: B });
    expect(getClientErrorGroup(db, 'k')).toEqual(row);
    countClientErrorGroup(db, 'k', 3, B);
    expect(getClientErrorGroup(db, 'k')).toMatchObject({
      lastSeenAt: B,
      totalCount: 5,
      unsentCount: 3,
    });
    countClientErrorGroup(db, 'k', 1, C);
    markClientErrorGroupSent(db, 'k', 3, C);
    expect(getClientErrorGroup(db, 'k')).toMatchObject({
      totalCount: 6,
      unsentCount: 1,
      lastSentAt: C,
    });
    markClientErrorGroupSent(db, 'k', 5, C);
    expect(getClientErrorGroup(db, 'k')?.unsentCount).toBe(0);
  });
});
