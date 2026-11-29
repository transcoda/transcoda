// TRANSCODA_ERROR_TRACKER_DSN: what the route forwards to a GlitchTip or Sentry, against a fake
// tracker on 127.0.0.1.
import { CLIENT_ERRORS_PATH } from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { asSession, HOST, login, ORIGIN, type Session } from '../../app/testing/http.ts';
import { parseErrorTrackerDsn } from '../../platform/error-tracker.ts';
import type { Logger } from '../../platform/logger.ts';
import { CLIENT_ERROR_LOG_LIMIT } from './client-errors.ts';
import { envelopeEvent, type FakeTracker, fakeTracker, settledYet, watchPosts } from './testing.ts';

let t: TestApp;
let s: Session;
let tracker: FakeTracker | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
  await tracker?.close();
  tracker = null;
});

async function setup(forward: boolean) {
  const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  tracker = forward ? await fakeTracker('secretish') : null;
  t = createTestApp({
    log,
    config: { errorTracker: tracker ? parseErrorTrackerDsn(tracker.dsn) : null },
  });
  s = await login(t);
  return log;
}

const event = (over: Record<string, unknown> = {}) => ({
  kind: 'error',
  route: '/jobs/:id',
  version: '0.9.0',
  name: 'TypeError',
  message: 'x is not a function',
  stack: ['at f (/assets/index-abc123.js:1:5)'],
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

const forwarded = (log: Logger) =>
  vi
    .mocked(log.info)
    .mock.calls.filter(([e]) => typeof e === 'object' && e.msg.includes('forwarded'));

describe('forwarding to an error tracker', () => {
  it('is off by default', async () => {
    const log = await setup(false);
    expect(t.deps.config.errorTracker).toBeNull();
    expect((await post([event()])).status).toBe(204);
    expect(forwarded(log)).toEqual([]);
  });

  it('says once at start where reports go, by host only', async () => {
    const log = await setup(true);
    expect(forwarded(log)).toEqual([[{ msg: expect.any(String), host: tracker?.host }]]);
    expect(JSON.stringify(vi.mocked(log.info).mock.calls)).not.toContain('secretish');
  });

  it('forwards what the log line holds, scrubbed again: no path, title, URL, host, session or token', async () => {
    const log = await setup(true);
    const res = await post([
      event({
        route: '/libraries/Movies/files/Harbor Lights',
        message: 'open "Harbor Lights" at /media/Movies/Harbor Lights.mkv for jane@example.org',
        stack: ['at f (http://nas.example:8080/assets/index-abc123.js?x=1:1:5)'],
      }),
    ]);
    expect(res.status).toBe(204);
    await vi.waitFor(() => expect(tracker?.received).toHaveLength(1));
    const [got] = tracker?.received ?? [];
    const body = got?.body ?? '';
    expect(body).not.toMatch(/Harbor|Movies|media|nas\.example|jane|example\.org/);
    expect(body).not.toContain(s.csrf);
    expect(body).not.toContain('secretish');
    expect(got?.headers.cookie).toBeUndefined();
    const logged = vi
      .mocked(log.warn)
      .mock.calls.map(([e]) => e)
      .find((e) => typeof e === 'object' && e.msg === 'client_error') as Record<string, unknown>;
    const ev = envelopeEvent(body);
    expect(ev.transaction).toBe('<unknown>');
    expect(ev.exception).toEqual({
      values: [expect.objectContaining({ type: 'TypeError', value: logged.message })],
    });
    expect(JSON.stringify(ev.exception)).toContain('"filename":"/assets/index-abc123.js"');
  });

  it('answers at once even when the tracker hangs', async () => {
    await setup(true);
    if (tracker) tracker.answer = 'hang';
    const posts = watchPosts(() => tracker);
    expect((await post([event()])).status).toBe(204);
    // The route answered while its forward is still waiting on the tracker, which never answers:
    // it did not wait for it. (Not timed: a slow machine must not fail this.)
    const [forward] = posts();
    expect(forward).toBeDefined();
    if (forward) expect(await settledYet(forward)).toBe(false);
    await vi.waitFor(() => expect(tracker?.received).toHaveLength(1));
  });

  it('forwards no more than the log takes: the same limit a minute', async () => {
    await setup(true);
    const posts = watchPosts(() => tracker);
    const many = Array.from({ length: 20 }, () => event());
    for (let i = 0; i < 4; i += 1) expect((await post(many)).status).toBe(204);
    // Every forward has started by now, so the count is final; then wait for the tracker's
    // answers rather than a fixed time, which a slow machine (emulation, load) can outlast.
    expect(posts()).toHaveLength(CLIENT_ERROR_LOG_LIMIT);
    await Promise.all(posts());
    expect(tracker?.received).toHaveLength(CLIENT_ERROR_LOG_LIMIT);
  });
});
