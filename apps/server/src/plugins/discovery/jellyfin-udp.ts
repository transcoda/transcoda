import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { type Classify, discoverable } from './targets.ts';

// Jellyfin's own discovery: a fixed question to UDP port 7359, answered by every Jellyfin server
// that hears it with `{ Address, Id, Name, EndpointAddress }`. The only broadcast core sends.

export const JELLYFIN_PORT = 7359;
export const JELLYFIN_QUESTION = 'who is JellyfinServer?';
/** How long core listens for answers. */
export const LISTEN_MS = 2_000;
/** Most answers kept; the rest are dropped unread. */
export const MAX_REPLIES = 16;
/** Longest answer read. */
const MAX_REPLY_BYTES = 4_096;

export interface UdpReply {
  /** The address the datagram came from. */
  from: string;
  text: string;
}

export type Broadcast = (targets: readonly string[], signal: AbortSignal) => Promise<UdpReply[]>;

/**
 * Sends the question to each target address and collects answers for `LISTEN_MS` (tests send to
 * another `port` on loopback).
 */
export const jellyfinBroadcast = (
  targets: readonly string[],
  signal: AbortSignal,
  port = JELLYFIN_PORT,
): Promise<UdpReply[]> =>
  new Promise((resolve) => {
    const replies: UdpReply[] = [];
    if (signal.aborted) {
      resolve(replies);
      return;
    }
    const socket = createSocket({ type: 'udp4', reuseAddr: false });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', close);
      socket.close();
      resolve(replies);
    };
    const timer = setTimeout(close, LISTEN_MS);
    signal.addEventListener('abort', close, { once: true });
    socket.on('error', close);
    socket.on('message', (msg, rinfo) => {
      if (replies.length >= MAX_REPLIES || msg.length > MAX_REPLY_BYTES) return;
      replies.push({ from: rinfo.address, text: msg.toString('utf8') });
      if (replies.length >= MAX_REPLIES) close();
    });
    socket.bind(0, () => {
      if (closed) return;
      socket.setBroadcast(true);
      for (const target of targets) {
        socket.send(JELLYFIN_QUESTION, port, target, () => undefined);
      }
    });
  });

/**
 * Where an answer says its server is, or null. The answer is data from the network: it is used
 * only when it came from a discoverable address and its `Address` is an http(s) url whose host is
 * a discoverable IPv4 literal. The HTTP probe then has to confirm it.
 */
export function parseJellyfinReply(
  reply: UdpReply,
  classify?: Classify,
): { address: string; port: number; scheme: 'http' | 'https' } | null {
  if (!discoverable(reply.from, classify)) return null;
  let body: unknown;
  try {
    body = JSON.parse(reply.text);
  } catch {
    return null;
  }
  const raw = (body as { Address?: unknown } | null)?.Address;
  if (typeof raw !== 'string' || raw.length > 256) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!isIPv4(url.hostname) || !discoverable(url.hostname, classify)) return null;
  const scheme = url.protocol === 'https:' ? 'https' : 'http';
  const port = url.port === '' ? (scheme === 'https' ? 443 : 80) : Number(url.port);
  return { address: url.hostname, port, scheme };
}
