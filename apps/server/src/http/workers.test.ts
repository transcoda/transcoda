// Who may call the worker routes, and where a worker's token gets nowhere (docs/workers.md).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../app/testing/app.ts';
import { asSession, bearer, createToken, HOST, login, type Session } from '../app/testing/http.ts';
import { findUserByUsername } from '../db/repos/users.ts';
import { insertWorker } from '../db/repos/workers.ts';
import { isWorkerUpload } from './workers.ts';

let t: TestApp;
let admin: Session;
let workerToken: string;
beforeEach(async () => {
  t = createTestApp();
  admin = await login(t);
  const user = findUserByUsername(t.db, 'admin');
  if (!user) throw new Error('admin');
  const issued = t.deps.tokens.createForWorker(user.id, 'Attic');
  insertWorker(t.db, {
    id: 'w1',
    name: 'Attic',
    tokenId: issued.id,
    createdAt: t.clock.now().toISOString(),
    createdBy: user.id,
  });
  workerToken = issued.token;
});
afterEach(() => t.close());

const hello = {
  appVersion: '9.9.9',
  ffmpegVersion: null,
  capabilities: {},
  encodeSlots: 1,
  name: null,
};
const post = (path: string, headers: Record<string, string>, host = HOST) =>
  t.app.request(path, {
    method: 'POST',
    headers: { host, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(hello),
  });

describe('the worker routes', () => {
  it('take a worker token only: a session, an admin token or nothing is refused', async () => {
    expect((await post('/api/workers/hello', bearer(workerToken))).status).toBe(200);
    const { token } = await createToken(t, admin, { name: 'all', scopes: ['read', 'metrics'] });
    for (const headers of [{}, bearer(token), asSession(admin, true), bearer('tcd_nope')]) {
      const res = await post('/api/workers/hello', headers);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
    }
  });

  it('a worker token gets nowhere else: REST, RPC, MCP, metrics, files', async () => {
    const auth = bearer(workerToken);
    const get = (path: string) => t.app.request(path, { headers: { host: HOST, ...auth } });
    expect((await get('/api/v1/jobs')).status).toBe(401);
    expect((await get('/metrics')).status).toBe(401);
    expect((await get('/api/v1/jobs/x/log/download')).status).toBe(401);
    const mcp = await t.app.request('/mcp', {
      method: 'POST',
      headers: {
        host: HOST,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...auth,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(mcp.status).toBe(401);
  });

  it('a removed or revoked worker token is refused', async () => {
    t.db.prepare('UPDATE api_tokens SET revoked_at = ?').run(t.clock.now().toISOString());
    expect((await post('/api/workers/hello', bearer(workerToken))).status).toBe(401);
  });

  it('the host check applies', async () => {
    const res = await post('/api/workers/hello', bearer(workerToken), 'evil.example');
    expect(res.status).toBe(403);
  });

  it('only the upload skips the 2 MB body limit', async () => {
    expect(isWorkerUpload('/api/workers/leases/abc/output')).toBe(true);
    expect(isWorkerUpload('/api/workers/leases/abc/heartbeat')).toBe(false);
    expect(isWorkerUpload('/api/workers/leases/a/b/output')).toBe(false);
    const big = await t.app.request('/api/workers/leases/x/heartbeat', {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...bearer(workerToken) },
      body: 'x'.repeat(2_000_001),
    });
    expect(big.status).toBe(413);
  });
});
