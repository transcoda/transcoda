// A worker's calls to its server (docs/workers.md, "How a worker talks to the server"). Every
// answer is checked against the protocol's schemas; the token goes in the Authorization header
// only and is never logged.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { z } from 'zod';
import {
  type HeartbeatBody,
  type HeartbeatReply,
  HeartbeatReplySchema,
  type HelloBody,
  type HelloReply,
  HelloReplySchema,
  type Lease,
  LeaseReplySchema,
  SHA256_HEADER,
  WORKER_PATHS,
} from '../engine/remote/protocol.ts';

/** The server said the lease is not live: stop, kill ffmpeg and clean up. */
export class LeaseGone extends Error {}

/** Any other failed call, with its status (0: no answer). */
export class CallFailed extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const leasePath = (path: string, id: string, n?: number) =>
  path.replace(':id', encodeURIComponent(id)).replace(':n', String(n ?? 0));

export class WorkerClient {
  constructor(
    private readonly serverUrl: string,
    private readonly token: string,
    private readonly onOk: () => void = () => {},
  ) {}

  hello(body: HelloBody): Promise<HelloReply> {
    return this.json(WORKER_PATHS.hello, body, HelloReplySchema);
  }

  async lease(freeSlots: number, signal?: AbortSignal): Promise<Lease | null> {
    return (await this.json(WORKER_PATHS.lease, { freeSlots }, LeaseReplySchema, signal)).lease;
  }

  heartbeat(leaseId: string, body: HeartbeatBody): Promise<HeartbeatReply> {
    return this.json(leasePath(WORKER_PATHS.heartbeat, leaseId), body, HeartbeatReplySchema);
  }

  /** Downloads an input to `dest`; its sha-256 and size as read. */
  async download(
    leaseId: string,
    index: number,
    dest: string,
    signal?: AbortSignal,
  ): Promise<{ sha256: string; size: number }> {
    const res = await this.call(leasePath(WORKER_PATHS.input, leaseId, index), {
      method: 'GET',
      ...(signal ? { signal } : {}),
    });
    if (!res.body) throw new CallFailed(res.status, 'the input came without a body');
    const hash = createHash('sha256');
    let size = 0;
    const counted = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream).map(
      (chunk: Buffer) => {
        hash.update(chunk);
        size += chunk.length;
        return chunk;
      },
    );
    await pipeline(counted, createWriteStream(dest, { mode: 0o600 }), signal ? { signal } : {});
    return { sha256: hash.digest('hex'), size };
  }

  /**
   * Sends the output with its length and sha-256 (node:http, so the Content-Length is the real
   * one, never chunked). Resolves with the status; LeaseGone for 410.
   */
  upload(leaseId: string, file: string, size: number, sha256: string): Promise<number> {
    const url = new URL(leasePath(WORKER_PATHS.output, leaseId), this.serverUrl);
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${this.token}`,
            'content-type': 'application/octet-stream',
            'content-length': String(size),
            [SHA256_HEADER]: sha256,
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            if (status === 410) reject(new LeaseGone('the lease is not live'));
            else {
              if (status === 200) this.onOk();
              resolve(status);
            }
          });
        },
      );
      req.on('error', (err) => reject(new CallFailed(0, err.message)));
      createReadStream(file)
        .on('error', (err) => req.destroy(err))
        .pipe(req);
    });
  }

  private async json<S extends z.ZodType>(
    path: string,
    body: unknown,
    schema: S,
    signal?: AbortSignal,
  ): Promise<z.infer<S>> {
    const res = await this.call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    const parsed = schema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new CallFailed(res.status, 'the server answered something else');
    return parsed.data;
  }

  private async call(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(new URL(path, this.serverUrl), {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${this.token}`,
        },
        redirect: 'error',
      });
    } catch (err) {
      throw new CallFailed(0, err instanceof Error ? err.message : 'no answer');
    }
    if (res.status === 410) {
      await res.body?.cancel();
      throw new LeaseGone('the lease is not live');
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new CallFailed(res.status, `the server answered ${res.status}`);
    }
    this.onOk();
    return res;
  }
}
