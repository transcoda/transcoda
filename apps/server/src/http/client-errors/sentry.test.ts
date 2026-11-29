import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseErrorTrackerDsn } from '../../platform/error-tracker.ts';
import type { Logger } from '../../platform/logger.ts';
import { VERSION } from '../../platform/version.ts';
import { createSentrySink, sentryEnvelope } from './sentry.ts';
import type { ClientErrorReport } from './sink.ts';
import { envelopeEvent, type FakeTracker, fakeTracker } from './testing.ts';

const report = (over: Partial<ClientErrorReport> = {}): ClientErrorReport => ({
  kind: 'render',
  route: '/jobs/:id',
  version: '0.10.0',
  name: 'TypeError',
  message: 'x is not a function',
  stack: [
    'at inner (src/jobs/JobPage.tsx:3:1)',
    'at outer (src/App.tsx:10:2)',
    'at <anonymous>:1:1',
  ],
  count: 2,
  receivedAt: new Date('2026-11-28T12:00:00Z'),
  ...over,
});

const opts = {
  eventId: 'a'.repeat(32),
  sentAt: new Date('2026-11-28T12:00:01Z'),
  environment: 'production',
};

describe('sentryEnvelope', () => {
  it('is an envelope header, an item header with the length, and the event', () => {
    const lines = sentryEnvelope(report(), opts).split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0] as string)).toEqual({
      event_id: opts.eventId,
      sent_at: '2026-11-28T12:00:01.000Z',
    });
    expect(JSON.parse(lines[1] as string)).toEqual({
      type: 'event',
      length: Buffer.byteLength(lines[2] as string),
    });
  });

  it('holds the report and nothing else: no user, IP, request or server name', () => {
    const event = envelopeEvent(sentryEnvelope(report(), opts));
    expect(event).toEqual({
      event_id: opts.eventId,
      timestamp: Date.parse('2026-11-28T12:00:00Z') / 1000,
      platform: 'other',
      level: 'error',
      logger: 'transcoda.web',
      release: 'transcoda@0.10.0',
      environment: 'production',
      transaction: '/jobs/:id',
      tags: { kind: 'render', route: '/jobs/:id' },
      extra: { count: 2 },
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'x is not a function',
            mechanism: { type: 'transcoda.render', handled: false },
            stacktrace: {
              // Oldest call first.
              frames: [
                { filename: '<anonymous>', lineno: 1, colno: 1, in_app: false },
                { function: 'outer', filename: 'src/App.tsx', lineno: 10, colno: 2, in_app: true },
                {
                  function: 'inner',
                  filename: 'src/jobs/JobPage.tsx',
                  lineno: 3,
                  colno: 1,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
      sdk: { name: 'transcoda.server', version: VERSION },
    });
  });

  it('leaves the stack trace out when there are no frames', () => {
    const event = envelopeEvent(sentryEnvelope(report({ stack: [] }), opts));
    const [value] = (event.exception as { values: Record<string, unknown>[] }).values;
    expect(value).not.toHaveProperty('stacktrace');
  });
});

describe('createSentrySink', () => {
  let tracker: FakeTracker;
  afterEach(async () => {
    await tracker.close();
  });

  it('posts the envelope to the DSN with the key in X-Sentry-Auth, in the background', async () => {
    tracker = await fakeTracker('pubkey', '12');
    const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const sink = createSentrySink(parseErrorTrackerDsn(tracker.dsn), {
      log,
      now: () => new Date('2026-11-28T12:00:01Z'),
      environment: 'test',
    });
    expect(sink.send(report())).toBeUndefined();
    await vi.waitFor(() => expect(tracker.received).toHaveLength(1));
    const [got] = tracker.received;
    expect(got?.path).toBe('/api/12/envelope/');
    expect(got?.headers['content-type']).toBe('application/x-sentry-envelope');
    expect(got?.headers['x-sentry-auth']).toBe(
      `Sentry sentry_version=7, sentry_key=pubkey, sentry_client=transcoda/${VERSION}`,
    );
    const event = envelopeEvent(got?.body ?? '');
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(event.environment).toBe('test');
    expect(log.warn).not.toHaveBeenCalled();
  });
});
