import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, AUDIT_AREAS, auditAreaOf, isAuditAction } from './audit.ts';

describe('audit actions', () => {
  it('are unique and of the form area.what', () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const a of AUDIT_ACTIONS) expect(a).toMatch(/^[a-z]+\.[a-z_]+$/);
  });

  it('keep each area together, in the order the filter shows them', () => {
    expect(AUDIT_AREAS).toEqual([
      'auth',
      'token',
      'user',
      'workflow',
      'plugin',
      'settings',
      'worker',
      'library',
      'job',
      'recycle',
    ]);
    const areas = AUDIT_ACTIONS.map(auditAreaOf);
    // Once an area's run ends, it never comes back.
    const runs = areas.filter((a, i) => i === 0 || areas[i - 1] !== a);
    expect(runs).toEqual([...AUDIT_AREAS]);
  });

  it('isAuditAction accepts the list and nothing else', () => {
    expect(isAuditAction('workflow.saved')).toBe(true);
    expect(isAuditAction('workflow')).toBe(false);
    expect(isAuditAction(undefined)).toBe(false);
  });
});
