import { describe, expect, it } from 'vitest';
import {
  ALWAYS,
  type BranchGuard,
  guardAnd,
  guardHolds,
  guardOr,
  guardPossible,
  isAlways,
} from './branch-guard.ts';

const take = (nodeId: string, port: string) => ({ workflowPath: [], nodeId, port });
const choices = (entries: [string, string | null][]) =>
  new Map(entries.map(([id, port]) => [`#${id}`, port]));

describe('branch guards', () => {
  it('ALWAYS and undefined hold for any choices; [] never does', () => {
    expect(isAlways(ALWAYS)).toBe(true);
    expect(isAlways(undefined)).toBe(true);
    expect(guardHolds(undefined, choices([]))).toBe(true);
    expect(guardHolds([], choices([]))).toBe(false);
    expect(guardPossible([], choices([]))).toBe(false);
  });

  it('a step behind an output runs once that output is taken', () => {
    const g = guardAnd(ALWAYS, take('scan', 'listed'));
    expect(g).toEqual([[take('scan', 'listed')]]);
    expect(guardHolds(g, choices([]))).toBe(false);
    expect(guardPossible(g, choices([]))).toBe(true);
    expect(guardHolds(g, choices([['scan', 'listed']]))).toBe(true);
    expect(guardHolds(g, choices([['scan', 'missing']]))).toBe(false);
    expect(guardPossible(g, choices([['scan', 'missing']]))).toBe(false);
    // Took none (it failed without naming one): nothing behind it runs.
    expect(guardPossible(g, choices([['scan', null]]))).toBe(false);
  });

  it('chains: behind two branching steps both must take the output', () => {
    const g = guardAnd(guardAnd(ALWAYS, take('a', 'yes')), take('b', 'one'));
    expect(guardHolds(g, choices([['a', 'yes']]))).toBe(false);
    expect(
      guardHolds(
        g,
        choices([
          ['a', 'yes'],
          ['b', 'one'],
        ]),
      ),
    ).toBe(true);
    expect(guardPossible(g, choices([['a', 'no']]))).toBe(false);
  });

  it('a step two outputs lead into runs when either is taken', () => {
    const g = guardOr(guardAnd(ALWAYS, take('a', 'yes')), guardAnd(ALWAYS, take('a', 'no')));
    expect(g).toHaveLength(2);
    expect(guardHolds(g, choices([['a', 'no']]))).toBe(true);
    expect(guardHolds(g, choices([['a', 'yes']]))).toBe(true);
    expect(guardPossible(g, choices([['a', null]]))).toBe(false);
  });

  it('or drops repeats and alternatives that ask more than another; always wins', () => {
    const one: BranchGuard = [[take('a', 'yes')]];
    const more: BranchGuard = [[take('a', 'yes'), take('b', 'one')]];
    expect(guardOr(one, one)).toEqual(one);
    expect(guardOr(more, one)).toEqual(one);
    expect(guardOr(one, ALWAYS)).toEqual(ALWAYS);
  });

  it('and drops an alternative that needs another output of the same step', () => {
    const g = guardAnd([[take('a', 'yes')]], take('a', 'no'));
    expect(g).toEqual([]);
    expect(guardAnd([[take('a', 'yes')]], take('a', 'yes'))).toEqual([[take('a', 'yes')]]);
  });
});
