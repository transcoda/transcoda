// The probe's own request against a loopback server: what it sends, what it reads and when it
// gives up. Which addresses it may reach is decided before (targets.ts, run.ts).
import { once } from 'node:events';
import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { DISCOVERY_BODY_BYTES } from '@transcoda/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DISCOVERY_USER_AGENT, PROBE_ANSWER_MS, type ProbeTarget, probeGet } from './probe.ts';

let server: Server;
let port = 0;
let seen: { path: string; method: string; headers: IncomingHttpHeaders }[] = [];
let answer: (path: string, res: ServerResponse) => void = (_p, res) => res.end();

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? '', method: req.method ?? '', headers: req.headers });
    answer(req.url ?? '', res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  seen = [];
});

const target = (): ProbeTarget => ({ address: '127.0.0.1', port, host: 'sonarr', scheme: 'http' });
const get = (path: string, signal = new AbortController().signal) =>
  probeGet(target(), path, signal);

describe('probeGet', () => {
  it('GETs the path with a fixed user agent and no credentials or cookies', async () => {
    answer = (_p, res) => res.setHeader('content-type', 'application/json').end('{"status":"OK"}');
    expect(await get('/ping')).toEqual({ status: 200, body: '{"status":"OK"}' });
    expect(seen).toHaveLength(1);
    const { method, headers, path } = seen[0] ?? { headers: {} };
    expect(method).toBe('GET');
    expect(path).toBe('/ping');
    expect(headers.host).toBe(`sonarr:${port}`);
    expect(headers['user-agent']).toBe(DISCOVERY_USER_AGENT);
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(Object.keys(headers).filter((h) => /key|token|auth/i.test(h))).toEqual([]);
  });

  it('does not follow a redirect: the answer is the redirect', async () => {
    answer = (path, res) => {
      if (path === '/ping') {
        res.statusCode = 302;
        res.setHeader('location', '/initialize.json');
        res.end();
      } else {
        res.end('{"apiKey":"never-read"}');
      }
    };
    expect(await get('/ping')).toEqual({ status: 302, body: '' });
    expect(seen.map((s) => s.path)).toEqual(['/ping']);
  });

  it(`reads at most ${DISCOVERY_BODY_BYTES} bytes of the body`, async () => {
    answer = (_p, res) => {
      res.write('a'.repeat(DISCOVERY_BODY_BYTES));
      res.write('b'.repeat(DISCOVERY_BODY_BYTES));
      // Never ended: the probe stops reading by itself.
    };
    const got = await get('/big');
    expect(got?.body.length).toBe(DISCOVERY_BODY_BYTES);
    expect(got?.body).not.toContain('b');
  });

  it(`gives up on an answer that takes longer than ${PROBE_ANSWER_MS} ms`, async () => {
    answer = () => {};
    const started = Date.now();
    expect(await get('/slow')).toBeNull();
    expect(Date.now() - started).toBeLessThan(PROBE_ANSWER_MS + 500);
  });

  it('answers null when nothing listens, and when the run is canceled', async () => {
    const closed = createServer();
    closed.listen(0, '127.0.0.1');
    await once(closed, 'listening');
    const free = (closed.address() as AddressInfo).port;
    closed.close();
    await once(closed, 'close');
    expect(
      await probeGet({ ...target(), port: free }, '/ping', new AbortController().signal),
    ).toBeNull();

    answer = () => {};
    const stop = new AbortController();
    const pending = get('/slow', stop.signal);
    stop.abort();
    expect(await pending).toBeNull();
    const aborted = new AbortController();
    aborted.abort();
    expect(await get('/ping', aborted.signal)).toBeNull();
  });
});
