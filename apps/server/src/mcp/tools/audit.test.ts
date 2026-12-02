import type { AuditListOutput } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { createToken, login, type Session } from '../../app/testing/http.ts';
import { mcpClient } from '../testing.ts';

let t: TestApp;
let s: Session;

beforeEach(async () => {
  t = createTestApp({ remoteAddr: '192.0.2.44' });
  s = await login(t);
});
afterEach(async () => {
  await t.close();
});

const text = (res: unknown) =>
  ((res as { content?: { text: string }[] }).content ?? [])[0]?.text ?? '';

describe('list_audit_log', () => {
  it('shows a change made over MCP as via mcp, by the token and its user, with the names quoted', async () => {
    const { token, id } = await createToken(t, s, {
      name: 'nightly agent',
      scopes: ['workflows:write', 'audit:read'],
    });
    const client = await mcpClient(t, token);
    const made = await client.callTool({
      name: 'create_workflow',
      arguments: { name: 'Shrink "movies"', kind: 'workflow' },
    });
    expect(made.isError).toBeFalsy();

    const res = await client.callTool({
      name: 'list_audit_log',
      arguments: { area: 'workflow' },
    });
    expect(res.isError).toBeFalsy();
    const data = res.structuredContent as AuditListOutput;
    expect(data.entries).toMatchObject([
      {
        action: 'workflow.created',
        actor: { kind: 'token', tokenId: id, tokenName: 'nightly agent', name: 'admin' },
        via: 'mcp',
        ip: '192.0.2.44',
        target: { kind: 'workflow', name: 'Shrink "movies"' },
      },
    ]);
    expect(text(res)).toContain(
      'workflow.created workflow "Shrink \\"movies\\"" by token "nightly agent" of "admin" via mcp from 192.0.2.44',
    );
    expect(text(res)).toContain('Entries are kept 180 days.');

    const firstUse = await client.callTool({
      name: 'list_audit_log',
      arguments: { action: 'token.first_used' },
    });
    expect((firstUse.structuredContent as AuditListOutput).entries).toMatchObject([
      { via: 'mcp', target: { kind: 'token', id } },
    ]);
  });

  it('pages with before, and refuses an argument it does not know', async () => {
    const { token } = await createToken(t, s, { name: 'a', scopes: ['audit:read'] });
    await createToken(t, s, { name: 'b', scopes: ['read'] });
    const client = await mcpClient(t, token);
    const first = await client.callTool({ name: 'list_audit_log', arguments: { limit: 1 } });
    const page = first.structuredContent as AuditListOutput;
    expect(page.entries).toHaveLength(1);
    expect(page.nextCursor).not.toBeNull();
    expect(text(first)).toContain(`More: before ${page.nextCursor}.`);
    const next = await client.callTool({
      name: 'list_audit_log',
      arguments: { limit: 1, before: page.nextCursor },
    });
    expect((next.structuredContent as AuditListOutput).entries[0]?.id).toBeLessThan(
      page.entries[0]?.id ?? 0,
    );
    const sneaky = await client.callTool({
      name: 'list_audit_log',
      arguments: { delete: true },
    });
    expect(sneaky.isError).toBe(true);
  });

  it('is absent for a token without audit:read, even with every other scope', async () => {
    const { token } = await createToken(t, s, {
      name: 'busy',
      scopes: ['read', 'plan', 'jobs:manage', 'jobs:approve', 'workflows:write'],
    });
    const client = await mcpClient(t, token);
    const { tools } = await client.listTools();
    expect(tools.map((x) => x.name)).not.toContain('list_audit_log');
  });
});
