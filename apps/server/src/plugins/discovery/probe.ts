import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { DISCOVERY_BODY_BYTES, type DiscoveryAnswer } from '@transcoda/shared';

// One discovery request: a GET to an address that was checked before (never a name looked up
// here), with no credentials, no cookies and no redirects followed, read up to 64 KiB.

/** Time to open the connection. */
export const PROBE_CONNECT_MS = 750;
/** Time for the whole answer, connection included. */
export const PROBE_ANSWER_MS = 1_500;
export const DISCOVERY_USER_AGENT = 'Transcoda-discovery';

export interface ProbeTarget {
  /** The checked IPv4 address the connection goes to. */
  address: string;
  port: number;
  /** The name the url shows and the Host header carries: a Docker name or the address. */
  host: string;
  scheme: 'http' | 'https';
}

export type ProbeGet = (
  target: ProbeTarget,
  path: string,
  signal: AbortSignal,
) => Promise<DiscoveryAnswer | null>;

/**
 * GETs `path` from the target. Answers the status and the start of the body, or null when the
 * service did not answer in time or the connection failed; why is never kept.
 */
export const probeGet: ProbeGet = (target, path, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    let settled = false;
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (answer: DiscoveryAnswer | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(whole);
      clearTimeout(connect);
      signal.removeEventListener('abort', onAbort);
      req.destroy();
      resolve(answer);
    };
    const onAbort = () => done(null);
    const mod = target.scheme === 'https' ? https : http;
    const req = mod.request({
      host: target.address,
      port: target.port,
      path,
      method: 'GET',
      agent: false,
      headers: {
        host: `${target.host}:${target.port}`,
        'user-agent': DISCOVERY_USER_AGENT,
        accept: 'application/json, text/html;q=0.9, */*;q=0.5',
      },
      ...(target.scheme === 'https' && isIP(target.host) === 0 ? { servername: target.host } : {}),
    });
    const whole = setTimeout(() => done(null), PROBE_ANSWER_MS);
    const connect = setTimeout(() => done(null), PROBE_CONNECT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('socket', (socket) => {
      if (!socket.connecting) clearTimeout(connect);
      else socket.once('connect', () => clearTimeout(connect));
    });
    req.on('error', () => done(null));
    req.on('response', (res) => {
      const status = res.statusCode ?? 0;
      const finish = () =>
        done({
          status,
          body: Buffer.concat(chunks).subarray(0, DISCOVERY_BODY_BYTES).toString('utf8'),
        });
      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        // Enough read: the rest is never looked at.
        if (size >= DISCOVERY_BODY_BYTES) finish();
      });
      res.on('end', finish);
      res.on('error', () => done(null));
    });
    req.end();
  });
