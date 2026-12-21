import { CLIENT_ERRORS_PATH, SSO_CALLBACK_PATH, SSO_START_PATH } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../app/testing/app.ts';
import {
  asSession,
  bearer,
  createToken,
  HOST,
  login,
  type Session,
  secondUser,
} from '../app/testing/http.ts';
import { WORKER_PATHS } from '../engine/remote/protocol.ts';
import { BACKUP_DOWNLOAD_PATH, BACKUP_DOWNLOAD_RULE } from './backup-download.ts';
import { CLIENT_ERRORS_RULE } from './client-errors/client-errors.ts';
import { JOB_LOG_PATH, JOB_LOG_RULE } from './job-log.ts';
import { JOB_POSTER_PATH, JOB_POSTER_RULE } from './job-poster.ts';
import { METRICS_PATH, METRICS_RULE } from './metrics.ts';
import { SSO_CALLBACK_RULE, SSO_START_RULE } from './oidc.ts';
import type { RouteRule } from './route-guard.ts';
import { TEST_OUTPUT_PATH, TEST_OUTPUT_RULE } from './test-output.ts';
import { TRIGGER_PATH, TRIGGER_RULE } from './trigger.ts';
import { WORKER_RULE } from './workers.ts';

/**
 * The plain routes beside the contract and what each needs (docs/dev/server-api.md, "Auth"). The
 * contract's own routes (`/rpc`, `/api/v1`) are checked procedure by procedure in
 * `rpc/router.permissions.test.ts`; `/mcp` takes tokens only and calls the router.
 */
const RULES: Record<string, RouteRule> = {
  [BACKUP_DOWNLOAD_PATH]: BACKUP_DOWNLOAD_RULE,
  [TEST_OUTPUT_PATH]: TEST_OUTPUT_RULE,
  [JOB_LOG_PATH]: JOB_LOG_RULE,
  [JOB_POSTER_PATH]: JOB_POSTER_RULE,
  [METRICS_PATH]: METRICS_RULE,
  [TRIGGER_PATH]: TRIGGER_RULE,
  [CLIENT_ERRORS_PATH]: CLIENT_ERRORS_RULE,
  [SSO_START_PATH]: SSO_START_RULE,
  [SSO_CALLBACK_PATH]: SSO_CALLBACK_RULE,
  ...Object.fromEntries(Object.values(WORKER_PATHS).map((p) => [p, WORKER_RULE])),
};

/**
 * The only plain routes anyone may call without signing in: single sign-on, where a person gets
 * their session. A new public route is a line here, in review.
 */
const PUBLIC = [SSO_START_PATH, SSO_CALLBACK_PATH];

/**
 * The only plain routes that take a remote worker's token, and nothing else (docs/workers.md). A
 * new one is a line here, in review.
 */
const WORKER_ONLY: string[] = Object.values(WORKER_PATHS);

/** Mounted by the app itself: middleware, the contract's handlers, MCP and the spec. */
const NOT_PLAIN = new Set(['/*', '/api/*', '/rpc/*', '/mcp', '/api/v1/*', '/api/openapi.json']);

const get = (t: TestApp, path: string, headers: Record<string, string>) =>
  t.app.request(path, { headers: { host: HOST, ...headers } });

describe('plain HTTP routes declare what they need', () => {
  let t: TestApp;
  let admin: Session;
  beforeEach(async () => {
    t = createTestApp();
    admin = await login(t);
  });
  afterEach(() => t.close());

  it('has a rule for every plain route the app mounts', () => {
    const mounted = new Set(t.app.routes.map((r) => r.path).filter((p) => !NOT_PLAIN.has(p)));
    expect([...mounted].sort()).toEqual(Object.keys(RULES).sort());
  });

  it('only the listed routes are public', () => {
    const open = Object.entries(RULES)
      .filter(([, rule]) => rule.public)
      .map(([path]) => path);
    expect(open.sort()).toEqual([...PUBLIC].sort());
  });

  it('only the listed routes take a worker token, and they take nothing else', async () => {
    const worker = Object.entries(RULES)
      .filter(([, rule]) => rule.worker)
      .map(([path]) => path);
    expect(worker.sort()).toEqual([...WORKER_ONLY].sort());
    const { token } = await createToken(t, admin, { name: 'm', scopes: ['read', 'metrics'] });
    for (const headers of [asSession(admin, true), bearer(token)]) {
      const res = await t.app.request('/api/workers/hello', {
        method: 'POST',
        headers: { host: HOST, 'content-type': 'application/json', ...headers },
        body: '{}',
      });
      expect(res.status).toBe(401);
    }
  });

  it('a session gets the route its role grants and a clear refusal for the rest', async () => {
    const viewer = await secondUser(t, 'viewer', 'ada');
    const backup = await get(
      t,
      '/api/v1/system/backups/x.sqlite/download',
      asSession(viewer, false),
    );
    expect(backup.status).toBe(403);
    expect(await backup.json()).toMatchObject({ code: 'FORBIDDEN', message: 'Needs an admin' });
    // Allowed through the guard: an unknown job is the route's own 404.
    expect((await get(t, '/api/v1/jobs/nope/log/download', asSession(viewer, false))).status).toBe(
      404,
    );
    expect((await get(t, '/metrics', asSession(viewer, false))).status).toBe(200);
    // An admin passes the backup guard: an unknown file is the route's own 404.
    expect(
      (await get(t, '/api/v1/system/backups/x.sqlite/download', asSession(admin, false))).status,
    ).toBe(404);
  });

  it('a token is refused the session-only routes, and the others by its effective scopes', async () => {
    const { token } = await createToken(t, admin, { name: 'ha', scopes: ['read', 'metrics'] });
    const log = await get(t, '/api/v1/jobs/nope/log/download', bearer(token));
    expect(log.status).toBe(403);
    expect(await log.json()).toMatchObject({ message: 'Job logs are downloaded in the UI' });
    expect((await get(t, '/metrics', bearer(token))).status).toBe(200);
    t.db.prepare(`UPDATE users SET role = 'operator'`).run();
    expect((await get(t, '/metrics', bearer(token))).status).toBe(200);
    const { token: reader } = await createToken(t, admin, { name: 'r', scopes: ['read'] });
    const refused = await get(t, '/metrics', bearer(reader));
    expect(await refused.json()).toMatchObject({ message: 'The token needs the "metrics" scope' });
  });
});
