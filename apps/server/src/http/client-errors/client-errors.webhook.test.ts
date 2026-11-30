// TRANSCODA_ERROR_WEBHOOK_URL: what the route sends to an error webhook, against a fake endpoint on
// 127.0.0.1.
import { CLIENT_ERRORS_PATH } from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { asSession, HOST, login, ORIGIN, type Session } from '../../app/testing/http.ts';
import type { Database } from '../../db/open.ts';
import { parseErrorWebhookUrl } from '../../platform/error-webhook.ts';
import type { Logger } from '../../platform/logger.ts';
import { type FakeTracker, fakeTracker, settledYet, watchPosts } from './testing.ts';
import type { ErrorWebhookPayload } from './webhook.ts';

let t: TestApp;
let s: Session;
let endpoint: FakeTracker | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
  await endpoint?.close();
  endpoint = null;
});

async function setup(on: boolean, db?: Database) {
  const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  endpoint ??= on ? await fakeTracker() : null;
  t = createTestApp({
    log,
    ...(db ? { db } : {}),
    config: {
      errorWebhook: endpoint
        ? parseErrorWebhookUrl(`http://${endpoint.host}/webhook/s3cret-path`)
        : null,
    },
  });
  // After a restart, the session made before it still holds.
  if (db === undefined) s = await login(t);
  return log;
}

const event = (over: Record<string, unknown> = {}) => ({
  kind: 'error',
  route: '/jobs/:id',
  version: '0.10.0',
  name: 'TypeError',
  message: 'x is not a function',
  stack: ['at f (/assets/index-Bx3k9_aZ.js:1:5)'],
  count: 1,
  ...over,
});

const post = (events: unknown[]) =>
  Promise.resolve(
    t.app.request(CLIENT_ERRORS_PATH, {
      method: 'POST',
      headers: { host: HOST, origin: ORIGIN, ...asSession(s, false) },
      body: JSON.stringify({ csrf: s.csrf, events }),
    }),
  );

const payloads = () =>
  (endpoint?.received ?? []).map((r) => JSON.parse(r.body) as ErrorWebhookPayload);

const webhookLines = (log: Logger) =>
  vi
    .mocked(log.info)
    .mock.calls.filter(([e]) => typeof e === 'object' && e.msg.includes('error webhook'));

describe('the error webhook', () => {
  it('is off by default: no table rows, nothing sent', async () => {
    const log = await setup(false);
    expect(t.deps.config.errorWebhook).toBeNull();
    expect((await post([event()])).status).toBe(204);
    expect(webhookLines(log)).toEqual([]);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM client_error_groups').get()).toEqual({ n: 0 });
  });

  it('says once at start where events go, by host only', async () => {
    const log = await setup(true);
    expect(webhookLines(log)).toEqual([[{ msg: expect.any(String), host: endpoint?.host }]]);
    expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain('s3cret');
  });

  it('opens one issue per group, scrubbed like the log line, and none again after a restart', async () => {
    await setup(true);
    const res = await post([
      event({ message: 'open "Harbor Lights" at /media/Movies/Harbor Lights.mkv' }),
      event({ message: 'open "Otter and Finch" at /media/Movies/Otter and Finch.mkv' }),
      event({ name: 'RangeError' }),
    ]);
    expect(res.status).toBe(204);
    await vi.waitFor(() => expect(endpoint?.received).toHaveLength(2));
    const body = endpoint?.received.map((r) => r.body).join('\n') ?? '';
    expect(body).not.toMatch(/Harbor|Otter|Movies|media/);
    expect(body).not.toContain(s.csrf);
    expect(endpoint?.received[0]?.headers.cookie).toBeUndefined();
    expect(payloads().map((p) => [p.event, p.error.name, p.error.topFrame])).toEqual([
      ['opened', 'TypeError', 'at f (/assets/index.js)'],
      ['opened', 'RangeError', 'at f (/assets/index.js)'],
    ]);
    await vi.waitFor(() =>
      expect(t.db.prepare('SELECT COUNT(*) AS n FROM client_error_groups').get()).toEqual({ n: 2 }),
    );

    const { db } = t;
    await t.close();
    await setup(true, db);
    const posts = watchPosts(() => endpoint);
    expect(
      (await post([event({ name: 'RangeError', stack: ['at f (/assets/index-Q7m-2pLc.js:2:9)'] })]))
        .status,
    ).toBe(204);
    // A post starts before the route answers, so none started means none is coming.
    expect(posts()).toEqual([]);
    expect(endpoint?.received).toHaveLength(2);
  });

  it('answers at once even when the webhook hangs', async () => {
    await setup(true);
    if (endpoint) endpoint.answer = 'hang';
    const posts = watchPosts(() => endpoint);
    expect((await post([event()])).status).toBe(204);
    // The route answered while its post still waits on the webhook, which never answers. Not
    // timed: a slow machine must not fail this.
    const [sent] = posts();
    expect(sent).toBeDefined();
    if (sent) expect(await settledYet(sent)).toBe(false);
    await vi.waitFor(() => expect(endpoint?.received).toHaveLength(1));
  });
});
