// POST /api/client-errors: the web UI's error reports (docs/dev/server-api.md, "Web UI error
// reports"). A signed-in browser session only. The body is the session's CSRF token and up to 20
// scrubbed events; each becomes a `client_error` log line and counts in
// `transcoda_client_errors_total`. Nothing leaves the server unless a sink is set: with
// `TRANSCODA_ERROR_TRACKER_DSN` each line the throttle lets through is forwarded to a GlitchTip or
// Sentry too (sentry.ts), exactly as logged; with `TRANSCODA_ERROR_WEBHOOK_URL` each new kind of
// error opens one issue through a webhook (webhook.ts), which keeps the groups it opened.
import { join } from 'node:path';
import { ClientErrorBatchSchema } from '@transcoda/shared';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { verifyCsrfToken } from '../../auth/csrf.ts';
import { checkOrigin } from '../../auth/host-check.ts';
import type { Logger } from '../../platform/logger.ts';
import type { AppDeps } from '../../rpc/context.ts';
import type { ResolvedAuth } from '../auth-context.ts';
import { guardRoute, type RouteRule } from '../route-guard.ts';
import { createSentrySink } from './sentry.ts';
import type { ClientErrorSink } from './sink.ts';
import { SourceMaps } from './source-maps.ts';
import { LogThrottle } from './throttle.ts';
import { createWebhookSink } from './webhook.ts';

/** Any signed-in person's browser session; the origin and CSRF checks follow in the handler. */
export const CLIENT_ERRORS_RULE: RouteRule = {
  permission: null,
  humanOnly: 'Error reports come from the web UI only',
  sameOrigin: false,
};

/** A full batch of 20 events is far below this. */
export const CLIENT_ERRORS_MAX_BYTES = 64_000;

/** `client_error` lines a minute, all tabs together. */
export const CLIENT_ERROR_LOG_LIMIT = 60;

/** 413 for a body over {@link CLIENT_ERRORS_MAX_BYTES}. */
export const clientErrorsBodyLimit = bodyLimit({
  maxSize: CLIENT_ERRORS_MAX_BYTES,
  onError: (c) =>
    c.json(
      {
        code: 'PAYLOAD_TOO_LARGE',
        message: `Request body is larger than ${CLIENT_ERRORS_MAX_BYTES} bytes`,
      },
      413,
    ),
});

const refuse = (c: Context, status: 400 | 401 | 403, code: string, message: string) =>
  c.json({ code, message }, status);

/** Where reports go besides the log, each only when its environment variable is set. */
function createSinks(deps: Pick<AppDeps, 'config' | 'db' | 'now'>, log: Logger): ClientErrorSink[] {
  const sinks: ClientErrorSink[] = [];
  const tracker = deps.config.errorTracker;
  if (tracker !== null) {
    sinks.push(createSentrySink(tracker, { log, now: deps.now, environment: deps.config.nodeEnv }));
    log.info({
      msg: 'client_error reports are forwarded to the error tracker',
      host: tracker.host,
    });
  }
  const webhook = deps.config.errorWebhook;
  if (webhook !== null) {
    sinks.push(createWebhookSink(webhook, { db: deps.db, log, now: deps.now }));
    // The host only: the URL's path or query may hold a secret.
    log.info({ msg: 'new client_error groups are sent to the error webhook', host: webhook.host });
  }
  return sinks;
}

/** The route's handler; one per app, holding the log throttle and the parsed source maps. */
export function createClientErrorsHandler(
  deps: Pick<
    AppDeps,
    'config' | 'db' | 'allowedHosts' | 'trustedProxies' | 'secretKey' | 'metrics' | 'now'
  >,
  log: Logger,
): (c: Context, resolved: ResolvedAuth) => Promise<Response> {
  const throttle = new LogThrottle(CLIENT_ERROR_LOG_LIMIT, () => deps.now().getTime());
  const maps = new SourceMaps(
    deps.config.webDistDir === null ? null : join(deps.config.webDistDir, 'assets'),
  );
  const sinks = createSinks(deps, log);

  return async (c, resolved) => {
    const refused = guardRoute(c, deps, resolved, '', CLIENT_ERRORS_RULE);
    if (refused) return refused;
    const { auth } = resolved;
    if (auth.kind !== 'session') return refuse(c, 401, 'UNAUTHORIZED', 'Authentication required');
    // The same origin rule as every cookie mutation (rpc/middleware.ts); the token is in the body
    // because sendBeacon cannot set a header.
    const req = c.req.raw;
    const origin = checkOrigin(req, deps.allowedHosts());
    const site = req.headers.get('sec-fetch-site')?.toLowerCase();
    if (
      !(origin === 'ok' || (origin === 'absent' && (site === 'same-origin' || site === 'none')))
    ) {
      return refuse(c, 403, 'CSRF_FAILED', 'Cross-site request refused');
    }
    let body: unknown;
    try {
      body = JSON.parse(await c.req.text());
    } catch {
      return refuse(c, 400, 'BAD_REQUEST', 'The body is not JSON');
    }
    const parsed = ClientErrorBatchSchema.safeParse(body);
    if (!parsed.success) return refuse(c, 400, 'BAD_REQUEST', 'Not an error report');
    if (!verifyCsrfToken(deps.secretKey, auth.sessionIdHash, parsed.data.csrf)) {
      return refuse(c, 403, 'CSRF_FAILED', 'Cross-site request refused');
    }

    for (const e of parsed.data.events) {
      deps.metrics.countClientErrors(e.kind, e.count);
      const take = throttle.take();
      if (take === 'first-drop') {
        log.warn({ msg: 'client_error throttled', limitPerMinute: CLIENT_ERROR_LOG_LIMIT });
      }
      if (take !== 'log') continue;
      const stack = await Promise.all(e.stack.map((f) => maps.resolve(f)));
      log.warn({
        msg: 'client_error',
        kind: e.kind,
        route: e.route,
        version: e.version,
        name: e.name,
        message: e.message,
        count: e.count,
        stack,
      });
      for (const sink of sinks) sink.send({ ...e, stack, receivedAt: deps.now() });
    }
    return c.body(null, 204);
  };
}
