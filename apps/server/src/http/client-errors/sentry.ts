// Forwards the web UI's error reports to a self-hosted GlitchTip or Sentry
// (`TRANSCODA_ERROR_TRACKER_DSN`), as a Sentry envelope built here: the event holds the scrubbed
// report and nothing else (no user, no IP, no request, no server name). The browser never talks
// to the tracker, and no Sentry SDK runs anywhere.
import { randomUUID } from 'node:crypto';
import type { ErrorTrackerTarget } from '../../platform/error-tracker.ts';
import type { Logger } from '../../platform/logger.ts';
import { VERSION } from '../../platform/version.ts';
import { type ClientErrorReport, type ClientErrorSink, HttpDelivery } from './sink.ts';

interface SentryFrame {
  function?: string;
  filename: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}

// A resolved frame: `at fn (src/x.tsx:3:1)`, `at /assets/a.js:1:5`, `at <anonymous>:1:1`.
const FRAME_RE = /^at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/;

/** One frame of a `client_error` stack as Sentry reads it. */
function sentryFrame(frame: string): SentryFrame {
  const m = FRAME_RE.exec(frame);
  if (!m) return { filename: '<unknown>', in_app: false };
  const [, fn, filename = '', line, column] = m;
  return {
    ...(fn ? { function: fn } : {}),
    filename,
    lineno: Number(line),
    colno: Number(column),
    in_app: filename.startsWith('src/') || filename.startsWith('/assets/'),
  };
}

interface EnvelopeOptions {
  /** 32 hex characters. */
  eventId: string;
  sentAt: Date;
  /** `production`, `development` or `test`. */
  environment: string;
}

/** The event Sentry stores for one report. */
function sentryEvent(report: ClientErrorReport, opts: EnvelopeOptions) {
  const frames = report.stack.map(sentryFrame).reverse(); // Sentry wants the oldest call first.
  return {
    event_id: opts.eventId,
    timestamp: report.receivedAt.getTime() / 1000,
    // Not `javascript`: for that platform Sentry may fill in the sender's IP address as the user's.
    platform: 'other',
    level: 'error',
    logger: 'transcoda.web',
    release: `transcoda@${report.version}`,
    environment: opts.environment,
    transaction: report.route,
    tags: { kind: report.kind, route: report.route },
    extra: { count: report.count },
    exception: {
      values: [
        {
          type: report.name,
          value: report.message,
          mechanism: { type: `transcoda.${report.kind}`, handled: false },
          ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
        },
      ],
    },
    sdk: { name: 'transcoda.server', version: VERSION },
  };
}

/** The envelope (`application/x-sentry-envelope`): a header line, an item header and the event. */
export function sentryEnvelope(report: ClientErrorReport, opts: EnvelopeOptions): string {
  const payload = JSON.stringify(sentryEvent(report, opts));
  return [
    JSON.stringify({ event_id: opts.eventId, sent_at: opts.sentAt.toISOString() }),
    JSON.stringify({ type: 'event', length: Buffer.byteLength(payload) }),
    payload,
  ].join('\n');
}

export function createSentrySink(
  target: ErrorTrackerTarget,
  deps: { log: Logger; now: () => Date; environment: string; timeoutMs?: number },
): ClientErrorSink {
  const delivery = new HttpDelivery({
    name: 'error tracker',
    host: target.host,
    log: deps.log,
    now: () => deps.now().getTime(),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
  });
  const headers = {
    'content-type': 'application/x-sentry-envelope',
    'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${target.publicKey}, sentry_client=transcoda/${VERSION}`,
  };
  return {
    send(report) {
      const body = sentryEnvelope(report, {
        eventId: randomUUID().replaceAll('-', ''),
        sentAt: deps.now(),
        environment: deps.environment,
      });
      void delivery.post(target.envelopeUrl, headers, body);
    },
  };
}
