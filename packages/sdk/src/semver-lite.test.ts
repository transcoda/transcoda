import { describe, expect, it } from 'vitest';
import { satisfies, validRange, validVersion } from './semver-lite.ts';

// Expected answers are semver's: `semver.satisfies(v, r, { includePrerelease: true })`.
describe('semver-lite', () => {
  it('reads versions as semver does', () => {
    for (const v of ['1.0.0', '0.1.0', '1.10.0', '1.0.0-rc.1', '2.4.1-beta.2+build.5']) {
      expect(validVersion(v), v).toBe(true);
    }
    for (const v of ['1', '1.0', 'v1.0.0', '01.0.0', '1.0.0 ', 'one', '1.0.0-']) {
      expect(validVersion(v), v).toBe(false);
    }
  });

  it.each([
    ['1.10.0', '^1', true],
    ['1.10.0', '^1.6', true],
    ['1.5.0', '^1.6', false],
    ['2.0.0', '^1', false],
    ['2.0.0', '^1 || ^2', true],
    ['1.0.0-rc.1', '^1', true],
    ['2.0.0-rc.1', '^1', false],
    ['1.2.3', '^1.2.3', true],
    ['1.2.3-rc.1', '^1.2.3', false],
    ['0.2.5', '^0.2', true],
    ['0.3.0', '^0.2', false],
    ['0.0.4', '^0.0.3', false],
    ['1.2.9', '~1.2', true],
    ['1.3.0', '~1.2', false],
    ['1.9.0', '>=1.6.0 <2', true],
    ['2.0.0', '>=1.6.0 <2', false],
    ['1.9.0', '>= 1.6', true],
    ['1.9.0', '1.x', true],
    ['1.9.0', '1', true],
    ['1.9.0', '*', true],
    ['1.9.0', '1.9.0', true],
    ['1.9.1', '=1.9.0', false],
    ['1.9.0', '>1.8', true],
    ['1.8.5', '>1.8', false],
    ['1.8.5', '<=1.8', true],
  ])('%s in %s: %s', (version, range, expected) => {
    expect(satisfies(version, range)).toBe(expected);
  });

  it('refuses what is not a range', () => {
    for (const r of ['', 'soon', '^', '1.x.3', '>=one', '1 - 2'])
      expect(validRange(r), r).toBe(false);
    expect(validRange('^1 || ^2')).toBe(true);
    expect(satisfies('1.0.0', 'soon')).toBe(false);
  });
});
