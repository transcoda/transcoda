import type { Context } from 'hono';
import { findJob } from '../db/repos/jobs/jobs.ts';
import type { AppDeps } from '../rpc/context.ts';
import type { ResolvedAuth } from './auth-context.ts';
import { guardRoute, type RouteRule } from './route-guard.ts';
import { fileResponse, jobDownloadName, openRegularFile } from './test-output.ts';

/**
 * Route of a job's whole ffmpeg log, under /api/v1 (outside the oRPC contract: it streams a file;
 * `jobs.log` answers only its tail).
 */
export const JOB_LOG_PATH = '/api/v1/jobs/:id/log/download';

/** Who may call it (docs/dev/server-api.md, "Auth"). */
export const JOB_LOG_RULE: RouteRule = {
  permission: 'read',
  humanOnly: 'Job logs are downloaded in the UI',
  sameOrigin: true,
};

/**
 * Downloads the job's ffmpeg log as it is now (a running job's log may grow after; the download
 * stops at the size it had when opened). Guarded like the test output: a person's browser session
 * only (every API token → 403; tokens read the tail with `jobs.log`), never cross-site, never
 * cached, addressed by job id only (the path comes from the job). No log yet → 404.
 */
export async function jobLogResponse(
  c: Context,
  deps: AppDeps,
  resolved: ResolvedAuth,
  remoteAddr: string,
): Promise<Response> {
  const refused = guardRoute(c, deps, resolved, remoteAddr, JOB_LOG_RULE);
  if (refused) return refused;
  const id = c.req.param('id') ?? '';
  const path = deps.engine.jobLogPath(id);
  // Named before the open, so nothing between the open and the response can throw.
  const name = jobDownloadName(findJob(deps.db, id)?.path, 'job', '.ffmpeg.log');
  // Read-only, no symlink, a regular file only (anything else is "no log yet").
  const opened = path === null ? null : await openRegularFile(path);
  if (!opened) return c.json({ error: 'NOT_FOUND' }, 404);
  // The test output's file response: Range, HEAD, and the stream closed when the client goes.
  return fileResponse(c, opened, 'text/plain; charset=utf-8', `attachment; filename="${name}"`);
}
