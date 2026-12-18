import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import {
  abortableGet,
  asSession,
  bearer,
  createToken,
  login,
  type Session,
} from '../../app/testing/http.ts';

/** Reads the stream until the server closes it ('closed') or `ms` pass ('open'). */
async function closesWithin(res: Response, ms: number): Promise<'closed' | 'open'> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const deadline = Date.now() + ms;
  try {
    while (Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), deadline - Date.now())),
      ]);
      if (next === 'timeout') return 'open';
      if (next.done) return 'closed';
    }
    return 'open';
  } finally {
    await reader.cancel().catch(() => {});
  }
}

describe('events.subscribe checks its caller again on every heartbeat', () => {
  let t: TestApp;
  let admin: Session;
  beforeEach(async () => {
    t = createTestApp({ heartbeatMs: 10 });
    admin = await login(t);
  });
  afterEach(() => t.close());

  const open = async (headers: Record<string, string>) => {
    const client = abortableGet(t, '/events', { accept: 'text/event-stream', ...headers });
    const res = await client.response;
    expect(res.status).toBe(200);
    return { res, client };
  };

  it('keeps a stream open while the caller may still read', async () => {
    const { token } = await createToken(t, admin, { name: 'ha', scopes: ['read'] });
    const { res, client } = await open(bearer(token));
    expect(await closesWithin(res, 100)).toBe('open');
    client.abort();
  });

  it('ends a token’s stream once the token is revoked', async () => {
    const { token } = await createToken(t, admin, { name: 'ha', scopes: ['read'] });
    const { res, client } = await open(bearer(token));
    t.db.prepare('UPDATE api_tokens SET revoked_at = ?').run(new Date().toISOString());
    expect(await closesWithin(res, 2000)).toBe('closed');
    client.abort();
  });

  it('ends a session’s stream once the account is disabled or the session ends', async () => {
    const first = await open(asSession(admin, false));
    t.db.prepare('UPDATE users SET disabled_at = ?').run(new Date().toISOString());
    expect(await closesWithin(first.res, 2000)).toBe('closed');
    first.client.abort();

    t.db.prepare('UPDATE users SET disabled_at = NULL').run();
    const second = await open(asSession(admin, false));
    t.db.prepare('DELETE FROM sessions').run();
    expect(await closesWithin(second.res, 2000)).toBe('closed');
    second.client.abort();
  });
});
