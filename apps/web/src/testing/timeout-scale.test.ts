import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeoutScale } from './timeout-scale.ts';

describe('timeoutScale', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reads WEB_TEST_TIMEOUT_SCALE as a factor', () => {
    vi.stubEnv('WEB_TEST_TIMEOUT_SCALE', '4');
    expect(timeoutScale()).toBe(4);
  });

  it('is 1 when the variable is unset, not a number, or below 1', () => {
    for (const value of ['', 'fast', '0.5', '-2']) {
      vi.stubEnv('WEB_TEST_TIMEOUT_SCALE', value);
      expect(timeoutScale()).toBe(1);
    }
  });
});
