import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  JELLYFIN_QUESTION,
  jellyfinBroadcast,
  LISTEN_MS,
  MAX_REPLIES,
  parseJellyfinReply,
} from './jellyfin-udp.ts';

const reply = (address: unknown, from = '192.168.1.20') => ({
  from,
  text: JSON.stringify({ Address: address, Id: 'abc', Name: 'Den', EndpointAddress: null }),
});

describe('parseJellyfinReply', () => {
  it('takes a private IPv4 address and its port, defaulting the port by scheme', () => {
    expect(parseJellyfinReply(reply('http://192.168.1.20:8096'))).toEqual({
      address: '192.168.1.20',
      port: 8096,
      scheme: 'http',
    });
    expect(parseJellyfinReply(reply('https://10.0.0.4'))).toEqual({
      address: '10.0.0.4',
      port: 443,
      scheme: 'https',
    });
  });

  it.each([
    ['a loopback address', reply('http://127.0.0.1:8096')],
    ['a metadata address', reply('http://169.254.169.254/')],
    ['a link-local address', reply('http://169.254.1.2:8096')],
    ['a public address', reply('http://192.0.3.1:8096')],
    ['a CGNAT address', reply('http://100.64.0.2:8096')],
    ['an IPv6 address', reply('http://[fd00::2]:8096')],
    ['a name', reply('http://jellyfin.example:8096')],
    ['another scheme', reply('file:///etc/passwd')],
    ['no address', reply(undefined)],
    ['junk', { from: '192.168.1.20', text: 'who knows' }],
    ['an answer from a public address', reply('http://192.168.1.20:8096', '192.0.3.1')],
  ])('refuses %s', (_label, r) => {
    expect(parseJellyfinReply(r)).toBeNull();
  });
});

describe('jellyfinBroadcast', () => {
  it(`asks with the fixed question, collects answers and stops after ${LISTEN_MS} ms`, async () => {
    const server = createSocket('udp4');
    const asked: string[] = [];
    server.on('message', (msg, rinfo) => {
      asked.push(msg.toString());
      for (let i = 0; i < MAX_REPLIES + 4; i++) {
        server.send(
          JSON.stringify({ Address: `http://192.168.1.${i + 1}:8096` }),
          rinfo.port,
          rinfo.address,
        );
      }
    });
    server.bind(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    try {
      const started = Date.now();
      const replies = await jellyfinBroadcast(['127.0.0.1'], new AbortController().signal, port);
      expect(asked).toEqual([JELLYFIN_QUESTION]);
      expect(replies.length).toBe(MAX_REPLIES);
      expect(replies[0]).toEqual({
        from: '127.0.0.1',
        text: '{"Address":"http://192.168.1.1:8096"}',
      });
      expect(Date.now() - started).toBeLessThan(LISTEN_MS + 500);
    } finally {
      server.close();
    }
  });

  it('stops listening when the run is canceled', async () => {
    const stop = new AbortController();
    const pending = jellyfinBroadcast(['127.0.0.1'], stop.signal, 9);
    stop.abort();
    expect(await pending).toEqual([]);
  });

  it('asks nothing when the run is already canceled', async () => {
    const server = createSocket('udp4');
    const asked: string[] = [];
    server.on('message', (msg) => asked.push(msg.toString()));
    server.bind(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    try {
      const started = Date.now();
      expect(await jellyfinBroadcast(['127.0.0.1'], AbortSignal.abort(), port)).toEqual([]);
      expect(Date.now() - started).toBeLessThan(LISTEN_MS);
      await new Promise((r) => setImmediate(r));
      expect(asked).toEqual([]);
    } finally {
      server.close();
    }
  });
});
