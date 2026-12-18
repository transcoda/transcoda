import { describe, expect, it } from 'vitest';
import { auditInputOf, NO_FILTER } from './use-audit-log.ts';

const NOW = new Date('2026-11-10T12:00:00.000Z');

describe('auditInputOf', () => {
  it('sends nothing but the page size with no filter', () => {
    expect(auditInputOf(NO_FILTER, NOW)).toEqual({ limit: 50 });
  });

  it('sends an area, an action, an actor and a start time', () => {
    expect(auditInputOf({ action: 'area:plugin', actor: '', period: 'all' }, NOW)).toEqual({
      limit: 50,
      area: 'plugin',
    });
    expect(
      auditInputOf({ action: 'workflow.saved', actor: 'token:t1', period: 'week' }, NOW),
    ).toEqual({
      limit: 50,
      action: 'workflow.saved',
      actor: 'token:t1',
      since: '2026-11-03T12:00:00.000Z',
    });
  });
});
