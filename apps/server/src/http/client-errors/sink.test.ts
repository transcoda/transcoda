import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../platform/logger.ts';
import { HttpDelivery } from './sink.ts';
import { type FakeTracker, fakeTracker } from './testing.ts';

let tracker: FakeTracker;

afterEach(async () => {
  await tracker.close();
});

function setup(timeoutMs = 2_000) {
  let now = 1_000_000;
  const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const delivery = new HttpDelivery({
    name: 'error tracker',
    host: tracker.host,
    log,
    now: () => now,
    timeoutMs,
  });
  const url = `http://${tracker.host}/api/9/envelope/`;
  return {
    log,
    post: () => delivery.post(url, { 'content-type': 'text/plain' }, 'body'),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('HttpDelivery', () => {
  it('posts once and logs nothing when the far end takes it', async () => {
    tracker = await fakeTracker();
    const d = setup();
    expect(await d.post()).toBe(true);
    expect(tracker.received).toEqual([
      expect.objectContaining({ method: 'POST', path: '/api/9/envelope/', body: 'body' }),
    ]);
    expect(d.log.warn).not.toHaveBeenCalled();
  });

  it('gives up after the timeout, logs it once and never retries', async () => {
    tracker = await fakeTracker();
    tracker.answer = 'hang';
    const d = setup(100);
    const started = Date.now();
    await d.post();
    expect(Date.now() - started).toBeLessThan(2_000);
    await d.post();
    expect(tracker.received).toHaveLength(2);
    expect(d.log.warn).toHaveBeenCalledTimes(1);
    expect(d.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ host: tracker.host, reason: 'timeout' }),
    );
  });

  it('logs the first failed status only, then once more when a post gets through again', async () => {
    tracker = await fakeTracker();
    tracker.answer = 500;
    const d = setup();
    expect(await d.post()).toBe(false);
    await d.post();
    expect(d.log.warn).toHaveBeenCalledTimes(1);
    expect(d.log.warn).toHaveBeenCalledWith(expect.objectContaining({ status: 500 }));
    tracker.answer = 200;
    await d.post();
    expect(d.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ msg: expect.stringContaining('works again') }),
    );
    tracker.answer = 401;
    await d.post();
    expect(d.log.warn).toHaveBeenCalledTimes(2);
    expect(tracker.received).toHaveLength(4);
  });

  it('names a refused connection', async () => {
    tracker = await fakeTracker();
    const d = setup();
    await tracker.close();
    await d.post();
    expect(d.log.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'ECONNREFUSED' }));
  });

  it('does not follow a redirect', async () => {
    tracker = await fakeTracker();
    tracker.answer = 307;
    tracker.answerHeaders = { location: 'http://127.0.0.1:1/elsewhere' };
    const d = setup();
    await d.post();
    expect(tracker.received).toHaveLength(1);
    expect(d.log.warn).toHaveBeenCalledWith(expect.objectContaining({ status: 307 }));
  });

  it("posts nothing for a 429's Retry-After", async () => {
    tracker = await fakeTracker();
    tracker.answer = 429;
    tracker.answerHeaders = { 'retry-after': '30' };
    const d = setup();
    await d.post();
    await d.post();
    expect(tracker.received).toHaveLength(1);
    d.advance(30_000);
    tracker.answer = 200;
    await d.post();
    expect(tracker.received).toHaveLength(2);
  });
});
