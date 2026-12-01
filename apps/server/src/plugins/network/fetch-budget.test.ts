import { describe, expect, it } from 'vitest';
import { DEFAULT_FETCH_BUDGET_BYTES, FetchBudget, FetchBudgetError } from './fetch-budget.ts';

const never = new AbortController().signal;
const aborted = () => new Error('aborted');

describe('FetchBudget', () => {
  it('defaults to 64 MB', () => {
    expect(new FetchBudget().totalBytes).toBe(DEFAULT_FETCH_BUDGET_BYTES);
    expect(DEFAULT_FETCH_BUDGET_BYTES).toBe(64_000_000);
  });

  it('serves waiters first come, first served: a small request does not pass a large one', async () => {
    const budget = new FetchBudget(100, 5_000);
    await budget.acquire(90, 0, never, aborted);
    const order: string[] = [];
    const large = budget.acquire(60, 0, never, aborted).then(() => order.push('large'));
    // 5 bytes would fit now, but the large waiter is first in line.
    const small = budget.acquire(5, 0, never, aborted).then(() => order.push('small'));
    await Promise.resolve();
    expect(order).toEqual([]);
    budget.release(90);
    await Promise.all([large, small]);
    expect(order).toEqual(['large', 'small']);
    expect(budget.inUse).toBe(65);
  });

  it('a waiter that times out or is aborted leaves the line and lets the next one in', async () => {
    const budget = new FetchBudget(100, 20);
    await budget.acquire(80, 0, never, aborted);
    const ctrl = new AbortController();
    const cancelled = budget.acquire(50, 0, ctrl.signal, aborted);
    const timedOut = budget.acquire(40, 0, never, aborted);
    ctrl.abort();
    await expect(cancelled).rejects.toThrow('aborted');
    await expect(timedOut).rejects.toBeInstanceOf(FetchBudgetError);
    // Nothing is left in line, so a request that fits goes ahead at once.
    await budget.acquire(20, 0, never, aborted);
    expect(budget.inUse).toBe(100);
  });

  it('refuses at once what the caller could never hold', async () => {
    const budget = new FetchBudget(100, 5_000);
    await expect(budget.acquire(30, 80, never, aborted)).rejects.toBeInstanceOf(FetchBudgetError);
    expect(budget.inUse).toBe(0);
  });
});
