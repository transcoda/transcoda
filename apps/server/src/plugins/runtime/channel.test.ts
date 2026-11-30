import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  CHANNEL_BURST_CHARS,
  CHANNEL_CHARS_PER_SECOND,
  createFrameReader,
  MAX_FRAME_CHARS,
  openChannel,
} from './channel.ts';

function reader(maxChars = 1_000) {
  const messages: unknown[] = [];
  const bad: string[] = [];
  const feed = createFrameReader({
    maxChars,
    onMessage: (m) => messages.push(m),
    onBadFrame: (why) => bad.push(why),
  });
  return { feed, messages, bad };
}

describe('createFrameReader', () => {
  it('parses newline-delimited JSON across chunk boundaries', () => {
    const { feed, messages, bad } = reader();
    feed('{"a":1}\n{"b"');
    feed(':2}\n');
    expect(messages).toEqual([{ a: 1 }, { b: 2 }]);
    expect(bad).toEqual([]);
  });

  it('reports a frame that is not JSON once, and ignores everything after it', () => {
    const { feed, messages, bad } = reader();
    feed('{"a":1}\n\u0000\u0000\u0000\tÿ\u000fgarbage\n{"b":2}\n');
    expect(messages).toEqual([{ a: 1 }]);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain('malformed message frame');
    feed('{"c":3}\n');
    expect(messages).toEqual([{ a: 1 }]);
    expect(bad).toHaveLength(1);
  });

  it('reports an oversized frame without waiting for its newline', () => {
    const { feed, messages, bad } = reader(10);
    feed('{"a":"0123456789');
    expect(messages).toEqual([]);
    expect(bad[0]).toContain('over 10 characters');
  });
});

describe('openChannel byte budget', () => {
  /** A channel over a PassThrough with a hand-driven clock and timers. */
  function channel(burstChars: number, charsPerSecond: number) {
    const socket = new PassThrough();
    const messages: unknown[] = [];
    let now = 0;
    const timers: Array<{ fn: () => void; ms: number }> = [];
    openChannel(
      socket,
      (event, arg) => {
        if (event === 'message') messages.push(arg);
      },
      {
        burstChars,
        charsPerSecond,
        now: () => now,
        setTimer: (fn, ms) => timers.push({ fn, ms }),
      },
    );
    const write = async (text: string) => {
      socket.write(text);
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { socket, messages, timers, write, tick: (ms: number) => (now += ms) };
  }

  const frame = (n: number) => `${JSON.stringify({ n, pad: 'x'.repeat(40) })}\n`;

  it('reads a burst, then pauses until the budget refills, and reads on afterwards', async () => {
    const c = channel(100, 100);
    await c.write(frame(1));
    await c.write(frame(2));
    expect(c.messages).toHaveLength(2);
    // 2 x 57 characters overdraw the 100 of the burst by 14: reading pauses, the chunk read so far counts.
    expect(c.socket.isPaused()).toBe(true);
    expect(c.timers).toEqual([{ fn: expect.any(Function), ms: 140 }]);
    await c.write(frame(3));
    expect(c.messages).toHaveLength(2);
    c.tick(140);
    c.timers[0]?.fn();
    await new Promise((resolve) => setImmediate(resolve));
    expect(c.messages).toHaveLength(3);
    // The bucket was just back at zero: the third frame overdraws it again.
    expect(c.timers.map((t) => t.ms)).toEqual([140, 570]);
  });

  it('refills over time, so a host within the rate never pauses', async () => {
    const c = channel(100, 100);
    for (let i = 0; i < 10; i++) {
      await c.write(frame(i));
      c.tick(1000);
    }
    expect(c.messages).toHaveLength(10);
    expect(c.timers).toEqual([]);
  });

  it('lets two messages at the cap through at once, then 4 MiB per second', () => {
    expect(CHANNEL_BURST_CHARS).toBe(2 * MAX_FRAME_CHARS);
    expect(CHANNEL_CHARS_PER_SECOND).toBe(4 * 1024 * 1024);
  });
});
