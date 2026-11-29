// Turns the web UI's error reports into one tracker issue per kind of error
// (`TRANSCODA_ERROR_WEBHOOK_URL`, docs/metrics.md "Opening an issue per new error"): the first report
// of a group posts an `opened` event, later ones are counted and post at most one `recurred` event a
// day. Groups that were opened are kept in `client_error_groups` (a hash and counts, no text), so a
// restart opens none again. Events hold the `client_error` line's fields and what is derived from
// them, nothing else.
import { createHash } from 'node:crypto';
import type { Database } from '../../db/open.ts';
import {
  countClientErrorGroup,
  getClientErrorGroup,
  insertClientErrorGroup,
  markClientErrorGroupSent,
} from '../../db/repos/client-error-groups.ts';
import type { ErrorWebhookTarget } from '../../platform/error-webhook.ts';
import type { Logger } from '../../platform/logger.ts';
import { VERSION } from '../../platform/version.ts';
import { type ClientErrorReport, type ClientErrorSink, HttpDelivery } from './sink.ts';

/** The payload's `schema`; raised only when a field changes meaning or goes away. */
export const ERROR_WEBHOOK_SCHEMA = 1;

/** A group posts at most one `recurred` event in this long. */
export const RECURRED_EVERY_MS = 24 * 3_600_000;

/** New groups opened an hour at most; more wait until they are reported again. */
export const OPENED_LIMIT_PER_HOUR = 10;

const TITLE_MAX = 200;

export type ErrorWebhookEventName = 'opened' | 'recurred';

/** What the webhook gets (docs/metrics.md, "The payload"). */
export interface ErrorWebhookPayload {
  schema: typeof ERROR_WEBHOOK_SCHEMA;
  event: ErrorWebhookEventName;
  /** The group key: 16 hex characters. */
  group: string;
  /** An issue title. */
  title: string;
  /** An issue body (`opened`) or a comment (`recurred`), Markdown. */
  body: string;
  error: {
    kind: ClientErrorReport['kind'];
    route: string;
    name: string;
    message: string;
    /** The group's top frame: line, column and bundle hash taken out. Null without a stack. */
    topFrame: string | null;
    /** The latest report's stack, top first. */
    stack: string[];
    /** The latest report's Transcoda version. */
    version: string;
  };
  /** Repeats reported since the group was opened. */
  count: number;
  /** Repeats since the last event (for `opened`, the first report's). */
  newCount: number;
  firstSeen: string;
  lastSeen: string;
  /** For `recurred`: when the previous event was sent. */
  previousSentAt: string | null;
  sentAt: string;
}

/**
 * A frame without what changes from build to build: `:line:column` and a bundle's content hash
 * (`at f (/assets/index-Bx3k9_aZ.js:1:5)` → `at f (/assets/index.js)`). Vite's hash is the last 8
 * characters before `.js`; a chunk name with dashes (`vendor-react`) is kept whole.
 */
export function normalizeFrame(frame: string): string {
  return frame
    .replace(/:\d+:\d+(\)?)$/, '$1')
    .replace(/(\/assets\/[^\s()]*?)-[\w-]{8}\.js\b/, '$1.js');
}

/**
 * The group a report belongs to: sha256 over its kind, route, error name, message and normalized
 * top frame, the first 16 hex characters. The version and the count are not part of it, so a new
 * release does not open a known error again.
 */
export function errorGroupKey(
  r: Pick<ClientErrorReport, 'kind' | 'route' | 'name' | 'message' | 'stack'>,
): string {
  const top = r.stack[0];
  const parts = [r.kind, r.route, r.name, r.message, top === undefined ? '' : normalizeFrame(top)];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

/** No backticks (they would end a code span) and no line breaks. */
const plain = (s: string) => s.replaceAll('`', "'").replace(/\s+/g, ' ');

function cut(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function issueTitle(r: ClientErrorReport): string {
  const what = r.message === '' ? r.name : `${r.name}: ${r.message}`;
  return cut(plain(`${what} (${r.route})`), TITLE_MAX);
}

interface GroupState {
  key: string;
  count: number;
  newCount: number;
  firstSeen: string;
  lastSeen: string;
  previousSentAt: string | null;
}

function issueBody(event: ErrorWebhookEventName, r: ClientErrorReport, g: GroupState): string {
  if (event === 'recurred') {
    return `Seen ${g.newCount} more time${g.newCount === 1 ? '' : 's'} since ${g.previousSentAt}, ${g.count} in all; last at ${g.lastSeen} (Transcoda ${plain(r.version)}).`;
  }
  // Code spans keep `@name` and `#123` in a message from becoming a mention or a link.
  const lines = [
    'An error in the Transcoda web UI, scrubbed as in the server log.',
    '',
    `- Error: \`${plain(r.name)}\`${r.message === '' ? '' : `: \`${plain(r.message)}\``}`,
    `- Kind: \`${r.kind}\``,
    `- Page: \`${plain(r.route)}\``,
    `- Version: \`${plain(r.version)}\``,
    `- First seen: ${g.firstSeen}`,
    `- Reports: ${g.count}`,
    // A relay finds the issue for a `recurred` event by searching for this.
    `- Group: \`${g.key}\``,
  ];
  if (r.stack.length > 0) {
    lines.push('', '```', ...r.stack.map(plain), '```');
  }
  return lines.join('\n');
}

export function errorWebhookPayload(
  event: ErrorWebhookEventName,
  r: ClientErrorReport,
  g: GroupState,
  sentAt: Date,
): ErrorWebhookPayload {
  const top = r.stack[0];
  return {
    schema: ERROR_WEBHOOK_SCHEMA,
    event,
    group: g.key,
    title: issueTitle(r),
    body: issueBody(event, r, g),
    error: {
      kind: r.kind,
      route: r.route,
      name: r.name,
      message: r.message,
      topFrame: top === undefined ? null : normalizeFrame(top),
      stack: r.stack,
      version: r.version,
    },
    count: g.count,
    newCount: g.newCount,
    firstSeen: g.firstSeen,
    lastSeen: g.lastSeen,
    previousSentAt: g.previousSentAt,
    sentAt: sentAt.toISOString(),
  };
}

export function createWebhookSink(
  target: ErrorWebhookTarget,
  deps: { db: Database; log: Logger; now: () => Date; timeoutMs?: number },
): ClientErrorSink {
  const { db, log, now } = deps;
  const delivery = new HttpDelivery({
    name: 'error webhook',
    host: target.host,
    log,
    now: () => now().getTime(),
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
  });
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': `transcoda/${VERSION}`,
    ...(target.authorization === null ? {} : { authorization: target.authorization }),
  };
  // New groups opened this hour plus openings still on their way count against the limit; a failed
  // opening gives its place back, so a webhook that was down does not use up the hour.
  const opens = { windowStart: Number.NEGATIVE_INFINITY, done: 0, onTheWay: 0, warned: false };
  function mayOpen(): boolean {
    const t = now().getTime();
    if (t - opens.windowStart >= 3_600_000 || t < opens.windowStart) {
      Object.assign(opens, { windowStart: t, done: 0, warned: false });
    }
    if (opens.done + opens.onTheWay < OPENED_LIMIT_PER_HOUR) return true;
    if (!opens.warned) {
      opens.warned = true;
      log.warn({
        msg: 'client_error groups over the hourly limit are not sent to the error webhook yet',
        limitPerHour: OPENED_LIMIT_PER_HOUR,
      });
    }
    return false;
  }
  /** Groups with an event on its way, and for an `opened` one, the repeats reported meanwhile. */
  const inFlight = new Map<string, number>();

  async function post(payload: ErrorWebhookPayload): Promise<boolean> {
    return delivery.post(
      target.url,
      { ...headers, 'x-transcoda-event': payload.event },
      JSON.stringify(payload),
    );
  }

  async function open(key: string, r: ClientErrorReport, at: string): Promise<void> {
    const state = {
      key,
      count: r.count,
      newCount: r.count,
      firstSeen: at,
      lastSeen: at,
      previousSentAt: null,
    };
    inFlight.set(key, 0);
    opens.onTheWay += 1;
    try {
      if (!(await post(errorWebhookPayload('opened', r, state, now())))) return;
      opens.done += 1;
      const meanwhile = inFlight.get(key) ?? 0;
      insertClientErrorGroup(db, {
        key,
        firstSeenAt: at,
        lastSeenAt: meanwhile > 0 ? now().toISOString() : at,
        totalCount: r.count + meanwhile,
        unsentCount: meanwhile,
        lastSentAt: now().toISOString(),
      });
    } finally {
      opens.onTheWay -= 1;
      inFlight.delete(key);
    }
  }

  async function recur(r: ClientErrorReport, state: GroupState): Promise<void> {
    inFlight.set(state.key, 0);
    try {
      if (await post(errorWebhookPayload('recurred', r, state, now()))) {
        markClientErrorGroupSent(db, state.key, state.newCount, now().toISOString());
      }
    } finally {
      inFlight.delete(state.key);
    }
  }

  // A database error must not fail the request that carried the report, nor go unhandled.
  const dbFailed = (err: unknown) =>
    log.warn({
      msg: 'client_error not sent to the error webhook',
      reason: err instanceof Error ? err.message : String(err),
    });
  const background = (p: Promise<void>) => {
    void p.catch(dbFailed);
  };

  function take(r: ClientErrorReport): void {
    const key = errorGroupKey(r);
    const at = r.receivedAt.toISOString();
    const pending = inFlight.get(key);
    const row = getClientErrorGroup(db, key);
    if (row === null) {
      if (pending !== undefined) {
        inFlight.set(key, pending + r.count);
        return;
      }
      if (mayOpen()) background(open(key, r, at));
      return;
    }
    countClientErrorGroup(db, key, r.count, at);
    if (pending !== undefined) return;
    if (r.receivedAt.getTime() - Date.parse(row.lastSentAt) < RECURRED_EVERY_MS) return;
    background(
      recur(r, {
        key,
        count: row.totalCount + r.count,
        newCount: row.unsentCount + r.count,
        firstSeen: row.firstSeenAt,
        lastSeen: at,
        previousSentAt: row.lastSentAt,
      }),
    );
  }

  return {
    send(report) {
      try {
        take(report);
      } catch (err) {
        dbFailed(err);
      }
    },
  };
}
