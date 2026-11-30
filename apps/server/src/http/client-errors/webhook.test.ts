import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../db/open.ts';
import { getClientErrorGroup } from '../../db/repos/client-error-groups.ts';
import { createTestDb } from '../../db/testing.ts';
import { parseErrorWebhookUrl } from '../../platform/error-webhook.ts';
import type { Logger } from '../../platform/logger.ts';
import type { ClientErrorReport, ClientErrorSink } from './sink.ts';
import { type FakeTracker, fakeTracker, watchPosts } from './testing.ts';
import {
  createWebhookSink,
  ERROR_WEBHOOK_SCHEMA,
  type ErrorWebhookPayload,
  errorGroupKey,
  errorWebhookPayload,
  normalizeFrame,
  OPENED_LIMIT_PER_HOUR,
  RECURRED_EVERY_MS,
} from './webhook.ts';

const T0 = new Date('2026-03-01T12:00:00.000Z');

const report = (over: Partial<ClientErrorReport> = {}): ClientErrorReport => ({
  kind: 'error',
  route: '/jobs/:id',
  version: '0.10.0',
  name: 'TypeError',
  message: 'x is not a function',
  stack: ['at f (src/jobs/JobPage/JobPage.tsx:12:5)', 'at g (src/App.tsx:3:1)'],
  count: 1,
  receivedAt: T0,
  ...over,
});

describe('normalizeFrame', () => {
  it('drops the line and column and a bundle hash, keeps the function and file', () => {
    expect(normalizeFrame('at f (src/jobs/JobPage.tsx:12:5)')).toBe('at f (src/jobs/JobPage.tsx)');
    expect(normalizeFrame('at f (/assets/index-Bx3k9_aZ.js:1:5)')).toBe('at f (/assets/index.js)');
    expect(normalizeFrame('at f (/assets/foo-bar-abcdefgh.js:1:1)')).toBe(
      'at f (/assets/foo-bar.js)',
    );
    expect(normalizeFrame('at f (/assets/foo-baz-abcdefgh.js:1:1)')).toBe(
      'at f (/assets/foo-baz.js)',
    );
    expect(normalizeFrame('at /assets/vendor-react-a1B2c3D4.js:1:9')).toBe(
      'at /assets/vendor-react.js',
    );
    expect(normalizeFrame('at <anonymous>:1:1')).toBe('at <anonymous>');
  });
});

describe('errorGroupKey', () => {
  it('is 16 hex characters, the same across versions, counts, lines and builds', () => {
    const key = errorGroupKey(report());
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(
      errorGroupKey(
        report({
          version: '0.11.0',
          count: 9,
          stack: ['at f (src/jobs/JobPage/JobPage.tsx:40:2)', 'at h (src/other.tsx:1:1)'],
        }),
      ),
    ).toBe(key);
  });

  it.each([
    ['kind', { kind: 'rejection' as const }],
    ['route', { route: '/libraries' }],
    ['name', { name: 'RangeError' }],
    ['message', { message: 'y is not a function' }],
    ['top frame', { stack: ['at other (src/jobs/JobPage/JobPage.tsx:12:5)'] }],
    ['no stack', { stack: [] }],
  ])('differs by %s', (_what, over) => {
    expect(errorGroupKey(report(over))).not.toBe(errorGroupKey(report()));
  });
});

describe('errorWebhookPayload', () => {
  it('opened: the documented shape, with an issue title and body', () => {
    const r = report();
    const p = errorWebhookPayload(
      'opened',
      r,
      {
        key: 'aaaaaaaaaaaaaaaa',
        count: 1,
        newCount: 1,
        firstSeen: T0.toISOString(),
        lastSeen: T0.toISOString(),
        previousSentAt: null,
      },
      T0,
    );
    expect(p).toEqual({
      schema: 1,
      event: 'opened',
      group: 'aaaaaaaaaaaaaaaa',
      title: 'TypeError: x is not a function (/jobs/:id)',
      body: expect.any(String),
      error: {
        kind: 'error',
        route: '/jobs/:id',
        name: 'TypeError',
        message: 'x is not a function',
        topFrame: 'at f (src/jobs/JobPage/JobPage.tsx)',
        stack: r.stack,
        version: '0.10.0',
      },
      count: 1,
      newCount: 1,
      firstSeen: '2026-03-01T12:00:00.000Z',
      lastSeen: '2026-03-01T12:00:00.000Z',
      previousSentAt: null,
      sentAt: '2026-03-01T12:00:00.000Z',
    } satisfies ErrorWebhookPayload);
    expect(p.body).toBe(
      [
        'An error in the Transcoda web UI, scrubbed as in the server log.',
        '',
        '- Error: `TypeError`: `x is not a function`',
        '- Kind: `error`',
        '- Page: `/jobs/:id`',
        '- Version: `0.10.0`',
        '- First seen: 2026-03-01T12:00:00.000Z',
        '- Reports: 1',
        '- Group: `aaaaaaaaaaaaaaaa`',
        '',
        '```',
        'at f (src/jobs/JobPage/JobPage.tsx:12:5)',
        'at g (src/App.tsx:3:1)',
        '```',
      ].join('\n'),
    );
  });

  it('keeps a mention or an issue reference in a message inside a code span', () => {
    const p = errorWebhookPayload(
      'opened',
      report({ message: 'ping @someone about #12 `x`' }),
      { key: 'k', count: 1, newCount: 1, firstSeen: 'a', lastSeen: 'a', previousSentAt: null },
      T0,
    );
    expect(p.body).toContain("- Error: `TypeError`: `ping @someone about #12 'x'`");
  });
});

describe('createWebhookSink', () => {
  let endpoint: FakeTracker;
  let db: Database;
  let now: Date;
  let log: Logger;
  // A sink starts its post synchronously in `send`, so `posts()` counts every post at once: a
  // test that checks nothing more was sent needs no fixed wait, which a slow machine outlasts.
  let posts: () => Promise<Response>[];

  beforeEach(async () => {
    endpoint = await fakeTracker();
    db = createTestDb();
    now = T0;
    log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    posts = watchPosts(() => endpoint);
  });
  /**
   * Waits until the sink is done with every post so far: the answers are in, and its remaining
   * steps after an answer (promise callbacks only) have run, since those come before the next
   * macrotask. Until then a group's opening is still on its way, and a report is only counted.
   */
  const sinkDone = async () => {
    await Promise.allSettled(posts());
    await new Promise((r) => setImmediate(r));
  };
  afterEach(async () => {
    vi.restoreAllMocks();
    await endpoint.close();
    db.close();
  });

  const sink = (url = `http://${endpoint.host}/hook/s3cret?token=t0ken`): ClientErrorSink =>
    createWebhookSink(parseErrorWebhookUrl(url), { db, log, now: () => now, timeoutMs: 1_000 });
  const payloads = () => endpoint.received.map((r) => JSON.parse(r.body) as ErrorWebhookPayload);
  const at = (ms: number) => {
    now = new Date(T0.getTime() + ms);
    return now;
  };

  it('posts one opened event for a new group, as JSON, and stores only the key and counts', async () => {
    const s = sink();
    s.send(report({ count: 2 }));
    await vi.waitFor(() => expect(endpoint.received).toHaveLength(1));
    const [got] = endpoint.received;
    expect(got?.path).toBe('/hook/s3cret?token=t0ken');
    expect(got?.headers['content-type']).toBe('application/json');
    expect(got?.headers['x-transcoda-event']).toBe('opened');
    expect(got?.headers.authorization).toBeUndefined();
    const [p] = payloads();
    expect(p).toMatchObject({
      schema: ERROR_WEBHOOK_SCHEMA,
      event: 'opened',
      count: 2,
      newCount: 2,
    });
    await vi.waitFor(() =>
      expect(getClientErrorGroup(db, errorGroupKey(report()))).toEqual({
        key: errorGroupKey(report()),
        firstSeenAt: T0.toISOString(),
        lastSeenAt: T0.toISOString(),
        totalCount: 2,
        unsentCount: 0,
        lastSentAt: T0.toISOString(),
      }),
    );
    expect(JSON.stringify(db.prepare('SELECT * FROM client_error_groups').all())).not.toMatch(
      /TypeError|function|jobs/,
    );
  });

  it('counts later reports and sends at most one recurred event a day, with the counts since', async () => {
    const s = sink();
    s.send(report());
    await vi.waitFor(() => expect(getClientErrorGroup(db, errorGroupKey(report()))).not.toBeNull());
    s.send(report({ receivedAt: at(1_000), count: 3 }));
    s.send(report({ receivedAt: at(RECURRED_EVERY_MS - 1), count: 1 }));
    expect(posts()).toHaveLength(1);
    s.send(report({ receivedAt: at(RECURRED_EVERY_MS), count: 2, version: '0.10.1' }));
    await vi.waitFor(() => expect(endpoint.received).toHaveLength(2));
    const recurred = payloads()[1];
    expect(recurred).toMatchObject({
      event: 'recurred',
      count: 7,
      newCount: 6,
      firstSeen: T0.toISOString(),
      lastSeen: at(RECURRED_EVERY_MS).toISOString(),
      previousSentAt: T0.toISOString(),
      error: expect.objectContaining({ version: '0.10.1' }),
    });
    expect(recurred?.body).toBe(
      `Seen 6 more times since ${T0.toISOString()}, 7 in all; last at ${now.toISOString()} (Transcoda 0.10.1).`,
    );
    expect(endpoint.received[1]?.headers['x-transcoda-event']).toBe('recurred');
    await vi.waitFor(() =>
      expect(getClientErrorGroup(db, errorGroupKey(report()))).toMatchObject({
        totalCount: 7,
        unsentCount: 0,
        lastSentAt: now.toISOString(),
      }),
    );
    s.send(report({ receivedAt: at(RECURRED_EVERY_MS + 1_000) }));
    expect(posts()).toHaveLength(2);
    expect(endpoint.received).toHaveLength(2);
  });

  it('opens a group once while its first post is still on its way, and counts the rest', async () => {
    endpoint.answerDelayMs = 200;
    const s = sink();
    for (let i = 0; i < 5; i += 1) s.send(report());
    expect(posts()).toHaveLength(1);
    await vi.waitFor(() =>
      expect(getClientErrorGroup(db, errorGroupKey(report()))).toMatchObject({
        totalCount: 5,
        unsentCount: 4,
      }),
    );
    expect(endpoint.received).toHaveLength(1);
  });

  it('keeps nothing when the webhook refuses, so the next report tries again', async () => {
    endpoint.answer = 500;
    const s = sink();
    s.send(report());
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledTimes(1));
    expect(getClientErrorGroup(db, errorGroupKey(report()))).toBeNull();
    endpoint.answer = 200;
    s.send(report({ receivedAt: at(1_000) }));
    await vi.waitFor(() => expect(getClientErrorGroup(db, errorGroupKey(report()))).not.toBeNull());
    expect(payloads().map((p) => p.event)).toEqual(['opened', 'opened']);
  });

  it('never opens a group again after a restart', async () => {
    sink().send(report());
    await vi.waitFor(() => expect(getClientErrorGroup(db, errorGroupKey(report()))).not.toBeNull());
    const restarted = sink();
    restarted.send(report({ receivedAt: at(60_000) }));
    expect(posts()).toHaveLength(1);
    expect(endpoint.received).toHaveLength(1);
    expect(getClientErrorGroup(db, errorGroupKey(report()))?.totalCount).toBe(2);
  });

  it('gives a failed opening its place back under the hourly limit', async () => {
    endpoint.answer = 500;
    const s = sink();
    for (let i = 0; i < OPENED_LIMIT_PER_HOUR + 2; i += 1) {
      s.send(report({ receivedAt: at(i * 1_000) }));
      expect(posts()).toHaveLength(i + 1);
      await sinkDone();
    }
    expect(endpoint.received).toHaveLength(OPENED_LIMIT_PER_HOUR + 2);
    endpoint.answer = 200;
    s.send(report({ receivedAt: at(60_000) }));
    await vi.waitFor(() => expect(getClientErrorGroup(db, errorGroupKey(report()))).not.toBeNull());
  });

  it(`opens at most ${OPENED_LIMIT_PER_HOUR} new groups an hour and says so once`, async () => {
    const s = sink();
    for (let i = 0; i < OPENED_LIMIT_PER_HOUR + 3; i += 1) s.send(report({ message: `boom ${i}` }));
    expect(posts()).toHaveLength(OPENED_LIMIT_PER_HOUR);
    await sinkDone();
    expect(endpoint.received).toHaveLength(OPENED_LIMIT_PER_HOUR);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ limitPerHour: OPENED_LIMIT_PER_HOUR }),
    );
    s.send(report({ message: 'boom 12', receivedAt: at(3_600_000) }));
    await vi.waitFor(() => expect(endpoint.received).toHaveLength(OPENED_LIMIT_PER_HOUR + 1));
  });

  it('sends a user and password in the URL as Basic auth, and never logs the URL', async () => {
    endpoint.answer = 503;
    const s = sink(`http://bot:pa55word@${endpoint.host}/hook/s3cret?token=t0ken`);
    s.send(report());
    await vi.waitFor(() => expect(endpoint.received).toHaveLength(1));
    expect(endpoint.received[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from('bot:pa55word').toString('base64')}`,
    );
    await vi.waitFor(() => expect(log.warn).toHaveBeenCalled());
    const logged = JSON.stringify([vi.mocked(log.warn).mock.calls, vi.mocked(log.info).mock.calls]);
    expect(logged).toContain(endpoint.host);
    expect(logged).not.toMatch(/s3cret|t0ken|pa55word|bot/);
  });

  it('never throws into the request when the database fails', () => {
    const s = sink();
    db.close();
    expect(() => s.send(report())).not.toThrow();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'client_error not sent to the error webhook' }),
    );
  });
});
