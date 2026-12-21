// The remote worker routes (docs/workers.md, "How a worker talks to the server"): hello, a lease
// request that waits for an offer, an input download, the heartbeat and the output upload. A
// worker's token only (scope `worker`, bound to its row): every other caller gets 401, and that
// token gets 401 everywhere else. Under `/api`, so the host check applies; the upload alone is
// exempt from the 2 MB body limit and checks its own size.
import type { Context, Hono } from 'hono';
import type { WorkerRow } from '../db/repos/workers.ts';
import {
  HeartbeatBodySchema,
  HelloBodySchema,
  LeaseBodySchema,
  parseBearer,
  parseContentLength,
  parseInputIndex,
  parseSha256,
  SHA256_HEADER,
  WORKER_PATHS,
} from '../engine/remote/protocol.ts';
import type { AppDeps } from '../rpc/context.ts';
import type { RouteRule } from './route-guard.ts';

/** A worker's own token only: no person's session, no other API token. */
export const WORKER_RULE: RouteRule = {
  permission: null,
  humanOnly: null,
  sameOrigin: false,
  worker: true,
};

/** Is this the upload, which streams a whole encode and so skips the 2 MB body limit? */
export function isWorkerUpload(path: string): boolean {
  return /^\/api\/workers\/leases\/[^/]+\/output$/.test(path);
}

const unauthorized = (c: Context) =>
  c.json({ code: 'UNAUTHORIZED', message: 'A worker token is required' }, 401);

const gone = (c: Context) =>
  c.json({ code: 'LEASE_GONE', message: 'The lease is not live; stop and clean up' }, 410);

/** The worker the bearer belongs to; null for any other caller. */
function workerOf(c: Context, deps: AppDeps): WorkerRow | null {
  const token = parseBearer(c.req.header('authorization'));
  return token === null ? null : (deps.tokens.authenticateWorker(token)?.worker ?? null);
}

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

const badBody = (c: Context) =>
  c.json({ code: 'BAD_REQUEST', message: 'The request body is not valid' }, 400);

export function mountWorkerRoutes(app: Hono, deps: AppDeps): void {
  const hub = deps.workers;

  app.post(WORKER_PATHS.hello, async (c) => {
    const worker = workerOf(c, deps);
    if (!worker) return unauthorized(c);
    const body = HelloBodySchema.safeParse(await jsonBody(c));
    if (!body.success) return badBody(c);
    return c.json(hub.hello(worker, body.data));
  });

  app.post(WORKER_PATHS.lease, async (c) => {
    const worker = workerOf(c, deps);
    if (!worker) return unauthorized(c);
    const body = LeaseBodySchema.safeParse(await jsonBody(c));
    if (!body.success) return badBody(c);
    const lease = await hub.poll(worker, body.data.freeSlots, c.req.raw.signal);
    if (lease === 'hello') {
      return c.json(
        { code: 'HELLO_FIRST', message: 'Say hello first: the server was updated' },
        409,
      );
    }
    return c.json({ lease });
  });

  app.get(WORKER_PATHS.input, async (c) => {
    const worker = workerOf(c, deps);
    if (!worker) return unauthorized(c);
    const index = parseInputIndex(c.req.param('n'));
    if (index === null) return c.json({ code: 'NOT_FOUND', message: 'No such input' }, 404);
    const got = await hub.input(worker, c.req.param('id') ?? '', index);
    if (got.status !== 200) {
      return got.status === 410
        ? gone(c)
        : c.json({ code: 'NOT_FOUND', message: 'No such input' }, 404);
    }
    return c.body(got.body, 200, {
      'content-type': 'application/octet-stream',
      'content-length': String(got.size),
      'cache-control': 'no-store',
    });
  });

  app.post(WORKER_PATHS.heartbeat, async (c) => {
    const worker = workerOf(c, deps);
    if (!worker) return unauthorized(c);
    const body = HeartbeatBodySchema.safeParse(await jsonBody(c));
    if (!body.success) return badBody(c);
    const got = hub.heartbeat(worker, c.req.param('id') ?? '', body.data);
    return got.status === 410 ? gone(c) : c.json(got.reply);
  });

  app.put(WORKER_PATHS.output, async (c) => {
    const worker = workerOf(c, deps);
    if (!worker) return unauthorized(c);
    const got = await hub.upload(worker, c.req.param('id') ?? '', {
      length: parseContentLength(c.req.header('content-length')),
      sha256: parseSha256(c.req.header(SHA256_HEADER)),
      body: c.req.raw.body,
    });
    if (got.status === 410) return gone(c);
    return c.json({ message: got.message }, got.status);
  });
}
