import type { ServerResponse } from 'node:http';
import { DEFAULT_LIMITS } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { FetchBudget } from './fetch-budget.ts';
import { fetchProxies } from './fetch-proxy.ts';
import { input, lan, origin, proxy, setHandler, useTestServer } from './testing.ts';

useTestServer();

/**
 * `/big` declares 800 bytes, sends 400 and holds the rest until `finishBig()`; `/small` answers
 * 500 bytes at once; `/chunked` streams 300 + 300 bytes without a declared length.
 */
function serve() {
  const held: ServerResponse[] = [];
  setHandler((req, res) => {
    if (req.url === '/big') {
      res.setHeader('Content-Length', '800');
      res.write('a'.repeat(400));
      held.push(res);
    } else if (req.url === '/chunked') {
      res.write('c'.repeat(300));
      setTimeout(() => res.end('c'.repeat(300)), 20);
    } else {
      res.end('b'.repeat(500));
    }
  });
  return {
    finishBig: () => {
      for (const res of held.splice(0)) res.end('a'.repeat(400));
    },
  };
}

const text = (path: string) => input(`${origin}${path}`, { accept: 'text' });

describe('FetchProxy server-wide budget', () => {
  it('fails a response that finds the budget full for too long, naming the budget', async () => {
    const { finishBig } = serve();
    const budget = new FetchBudget(1000, 50);
    const big = proxy({}, { budget }).fetch(text('/big'));
    await expect.poll(() => budget.inUse).toBe(800);
    // Another plugin's proxy shares the budget: 500 more bytes do not fit.
    const small = await proxy({}, { budget }).fetch(text('/small'));
    expect(small).toEqual({
      ok: false,
      error: {
        kind: 'failed',
        message:
          "the server's plugin fetch budget (1000 bytes, TRANSCODA_PLUGIN_FETCH_BUDGET_MB) stayed full for 0.05 s; other plugins are fetching large responses, try again later",
      },
    });
    finishBig();
    expect(await big).toMatchObject({ ok: true, response: { body: 'a'.repeat(800) } });
    expect(budget.inUse).toBe(0);
  });

  it('the proxies one factory makes share one budget', async () => {
    const { finishBig } = serve();
    const make = fetchProxies(DEFAULT_LIMITS, 1000, lan);
    const policy = { allowedOrigins: [origin], allowInsecureTls: false };
    const big = make('sonarr', policy).fetch(text('/big'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    let smallDone = false;
    const small = make('radarr', policy)
      .fetch(text('/small'))
      .finally(() => {
        smallDone = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(smallDone).toBe(false);
    finishBig();
    // radarr's 500 bytes waited for sonarr's 800 to be given back.
    expect(await big).toMatchObject({ ok: true });
    expect(await small).toMatchObject({ ok: true });
  });

  it('without a shared budget both responses are buffered at once', async () => {
    const { finishBig } = serve();
    const big = proxy().fetch(text('/big'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await proxy().fetch(text('/small'))).toMatchObject({ ok: true });
    finishBig();
    expect(await big).toMatchObject({ ok: true });
  });

  it('a waiting response goes ahead once bytes are given back', async () => {
    const { finishBig } = serve();
    const budget = new FetchBudget(1000, 5_000);
    const big = proxy({}, { budget }).fetch(text('/big'));
    await expect.poll(() => budget.inUse).toBe(800);
    const small = proxy({}, { budget }).fetch(text('/small'));
    setTimeout(finishBig, 30);
    expect(await big).toMatchObject({ ok: true });
    expect(await small).toMatchObject({ ok: true, response: { body: 'b'.repeat(500) } });
    expect(budget.inUse).toBe(0);
  });

  it('charges a body without a declared length as it arrives, and gives it all back', async () => {
    serve();
    const budget = new FetchBudget(1000, 50);
    const r = await proxy({}, { budget }).fetch(text('/chunked'));
    expect(r).toMatchObject({ ok: true, response: { body: 'c'.repeat(600) } });
    expect(budget.inUse).toBe(0);
  });

  it('fails at once a response that could never fit the budget', async () => {
    serve();
    const budget = new FetchBudget(400, 5_000);
    const r = await proxy({}, { budget }).fetch(text('/small'));
    expect(r).toEqual({
      ok: false,
      error: {
        kind: 'failed',
        message:
          "response larger than the server's plugin fetch budget (400 bytes, TRANSCODA_PLUGIN_FETCH_BUDGET_MB)",
      },
    });
    expect(budget.inUse).toBe(0);
  });

  it('gives the bytes back when the call times out while waiting, and holds none for accept none', async () => {
    const { finishBig } = serve();
    const budget = new FetchBudget(1000, 5_000);
    const big = proxy({}, { budget }).fetch(text('/big'));
    await expect.poll(() => budget.inUse).toBe(800);
    const late = await proxy({}, { budget }).fetch({ ...text('/small'), timeoutMs: 50 });
    expect(late).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    const drained = await proxy({}, { budget }).fetch({ ...text('/small'), accept: 'none' });
    expect(drained).toMatchObject({ ok: true, response: { body: null } });
    finishBig();
    await big;
    expect(budget.inUse).toBe(0);
  });

  it('keeps many small JSON answers at once well inside the default budget', async () => {
    setHandler((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    const budget = new FetchBudget();
    const proxies = Array.from({ length: 8 }, () => proxy({ fetchPerSecond: 1000 }, { budget }));
    const results = await Promise.all(
      proxies.flatMap((p) => [p.fetch(input(`${origin}/a`)), p.fetch(input(`${origin}/b`))]),
    );
    for (const r of results)
      expect(r).toMatchObject({ ok: true, response: { body: { ok: true } } });
    expect(budget.inUse).toBe(0);
  });
});
