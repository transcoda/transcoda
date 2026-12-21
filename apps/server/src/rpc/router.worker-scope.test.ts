import { contract } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../app/testing/app.ts';
import { bearer, createToken, HOST, login, type Session } from '../app/testing/http.ts';
import { findUserByUsername } from '../db/repos/users.ts';
import { insertWorker } from '../db/repos/workers.ts';
import { requirementsOf } from './middleware.ts';
import { createRouter } from './router.ts';

type Route = { method?: string; path?: string };
type Node = { '~orpc'?: { route: Route; middlewares?: readonly unknown[] } };

/** Every procedure: its dotted name, REST method and path (params filled in), and whether it is public. */
function procedures(
  node: unknown,
  impl: unknown,
  prefix = '',
): { name: string; method: string; path: string; isPublic: boolean }[] {
  if (typeof node !== 'object' || node === null) return [];
  const orpc = (node as Node)['~orpc'];
  if (orpc) {
    const requirement = requirementsOf(impl as Parameters<typeof requirementsOf>[0])[0];
    return [
      {
        name: prefix,
        method: orpc.route.method ?? 'POST',
        path: (orpc.route.path ?? '').replaceAll(/\{[^}]+\}/g, 'x'),
        isPublic: requirement?.kind === 'public',
      },
    ];
  }
  return Object.entries(node).flatMap(([key, child]) =>
    procedures(child, (impl as Record<string, unknown>)[key], prefix ? `${prefix}.${key}` : key),
  );
}

/**
 * The `worker` scope (docs/workers.md) as the metrics scope is tested in
 * `mcp/tool.metrics-scope.test.ts`: a worker's token unlocks nothing outside the worker routes.
 * Every procedure, `/mcp`, `/metrics` and the trigger webhooks answer it as they answer no token.
 */
describe('the worker scope', () => {
  let t: TestApp;
  let admin: Session;
  let worker: string;
  beforeEach(async () => {
    t = createTestApp();
    admin = await login(t);
    const owner = findUserByUsername(t.db, 'admin');
    if (!owner) throw new Error('no admin');
    const issued = t.deps.tokens.createForWorker(owner.id, 'Attic');
    insertWorker(t.db, {
      id: 'k1',
      name: 'Attic',
      tokenId: issued.id,
      createdAt: t.clock.now().toISOString(),
      createdBy: owner.id,
    });
    worker = issued.token;
    expect(t.deps.tokens.authenticateWorker(worker)?.worker.id).toBe('k1');
  });
  afterEach(() => t.close());

  const call = (method: string, path: string, headers: Record<string, string> = {}) =>
    t.app.request(path, {
      method,
      headers: { host: HOST, 'content-type': 'application/json', ...headers },
      ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
    });

  it('every procedure refuses it as no token at all; the public ones answer as to no one', async () => {
    const all = procedures(contract, createRouter());
    expect(all.length).toBeGreaterThan(100);
    let unauthorized = 0;
    for (const p of all) {
      const url = `/api/v1${p.path}`;
      const anon = await call(p.method, url);
      const res = await call(p.method, url, bearer(worker));
      expect({ name: p.name, status: res.status }).toEqual({ name: p.name, status: anon.status });
      if (p.isPublic) continue;
      // An empty body some procedures refuse before their guard runs (400): no one gets further.
      expect([400, 401]).toContain(res.status);
      if (res.status === 401) unauthorized += 1;
    }
    expect(unauthorized).toBeGreaterThan(all.length / 2);
    const me = await call('GET', '/api/v1/auth/me', bearer(worker));
    expect(await me.json()).toMatchObject({ user: null });
  });

  it('a token with every other scope gets past the same guards: the refusal is the scope', async () => {
    const { token } = await createToken(t, admin, {
      name: 'all',
      scopes: ['read', 'metrics', 'jobs:manage'],
    });
    expect((await call('GET', '/api/v1/workflows', bearer(token))).status).toBe(200);
    expect((await call('GET', '/api/v1/workflows', bearer(worker))).status).toBe(401);
    expect((await call('GET', '/metrics', bearer(token))).status).toBe(200);
  });

  it('/metrics and the trigger webhooks refuse it', async () => {
    expect((await call('GET', '/metrics', bearer(worker))).status).toBe(401);
    expect((await call('POST', '/api/triggers/any/hook', bearer(worker))).status).toBe(401);
  });

  it('/mcp refuses it', async () => {
    const res = await t.app.request('/mcp', {
      method: 'POST',
      headers: {
        host: HOST,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...bearer(worker),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });

  it('the workers list is for an admin session only', async () => {
    const { token } = await createToken(t, admin, { name: 'r', scopes: ['read'] });
    expect((await call('GET', '/api/v1/workers', bearer(token))).status).toBe(403);
    expect((await call('GET', '/api/v1/workers', bearer(worker))).status).toBe(401);
  });
});
