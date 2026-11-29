import { describe, expect, it } from 'vitest';
import { withJob } from './pinned-job.ts';

describe('withJob', () => {
  it('adds the job to an address without a query, and keeps an existing one', () => {
    expect(withJob('/workflows/w1', 'j1')).toBe('/workflows/w1?job=j1');
    expect(withJob('/workflows/w1?version=2', 'j1')).toBe('/workflows/w1?version=2&job=j1');
  });

  it('replaces a job already there, encodes it, and leaves the address alone without one', () => {
    expect(withJob('/workflows/w1?job=old', 'j 2')).toBe('/workflows/w1?job=j+2');
    expect(withJob('/workflows/w1?version=2', null)).toBe('/workflows/w1?version=2');
  });
});
