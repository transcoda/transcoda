import type { Context } from 'hono';
import { EXPOSITION_CONTENT_TYPE } from '../metrics/exposition.ts';
import type { AppDeps } from '../rpc/context.ts';
import type { ResolvedAuth } from './auth-context.ts';
import { guardRoute, type RouteRule } from './route-guard.ts';

/** Prometheus' default scrape path, outside `/api/v1` (a plain text body, not the contract). */
export const METRICS_PATH = '/metrics';

/** A token with `metrics`, or a session whose role grants it (a GET that changes nothing). */
export const METRICS_RULE: RouteRule = {
  permission: 'metrics',
  humanOnly: null,
  sameOrigin: false,
};

/**
 * The Prometheus scrape. A bearer token with the `metrics` scope, or a session whose role grants
 * it (a GET that changes nothing, so no CSRF check). Off with `TRANSCODA_METRICS=false`: 404 before auth.
 */
export async function metricsResponse(
  c: Context,
  deps: AppDeps,
  resolved: ResolvedAuth,
): Promise<Response> {
  if (!deps.config.metrics) return c.json({ code: 'NOT_FOUND', message: 'Not found' }, 404);
  const refused = guardRoute(c, deps, resolved, '', METRICS_RULE, {
    'www-authenticate': 'Bearer realm="transcoda"',
  });
  if (refused) return refused;
  const body = await deps.metrics.exposition();
  return c.body(body, 200, {
    'content-type': EXPOSITION_CONTENT_TYPE,
    'cache-control': 'no-store',
  });
}
