import { describe, expect, it } from 'vitest';
import { AuditListInputSchema, contract } from '../index.ts';

describe('audit router', () => {
  it('has one read-only procedure, GET /audit, after tokens', () => {
    expect(Object.keys(contract.audit)).toEqual(['list']);
    const keys = Object.keys(contract);
    expect(keys.indexOf('audit')).toBe(keys.indexOf('tokens') + 1);
    expect(contract.audit.list['~orpc'].route).toMatchObject({ method: 'GET', path: '/audit' });
  });

  it('filters by a known action or area only, and bounds the page', () => {
    expect(AuditListInputSchema.parse({})).toEqual({ limit: 50 });
    for (const input of [
      { action: 'workflow.saved' },
      { area: 'plugin' },
      { since: '2026-11-01T00:00:00.000Z', until: '2026-11-02T00:00:00Z' },
      { limit: 200, before: 12 },
    ]) {
      expect(AuditListInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(true);
    }
    for (const input of [
      { action: 'workflow' },
      { area: 'workflow.saved' },
      { since: 'yesterday' },
      { limit: 201 },
      { before: 0 },
    ]) {
      expect(AuditListInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });
});
