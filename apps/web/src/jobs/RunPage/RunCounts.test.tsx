import { cleanup, render, screen, within } from '@testing-library/react';
import type { RunDetail } from '@transcoda/contract';
import { RUN_OUTCOME_KEYS } from '@transcoda/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { dryRunSummary, RunCounts } from './RunCounts.tsx';

afterEach(cleanup);

const counts = (over: Partial<RunDetail['counts']>): RunDetail['counts'] => ({
  ...(Object.fromEntries(RUN_OUTCOME_KEYS.map((k) => [k, 0])) as Record<
    (typeof RUN_OUTCOME_KEYS)[number],
    number
  >),
  total: 0,
  beforeBytes: 0,
  afterBytes: 0,
  dependsOnSize: 0,
  sidecarsOnly: 0,
  ...over,
});

const tiles = () =>
  within(screen.getByRole('list', { name: 'Outcomes' }))
    .getAllByRole('listitem')
    .map((t) => t.textContent);

describe('RunCounts: jobs that only wrote subtitle files (#366)', () => {
  it('a real run counts them apart from Replaced, and its saving covers only the replaces', () => {
    render(
      <RunCounts
        counts={counts({
          done: 3,
          sidecarsOnly: 2,
          total: 3,
          beforeBytes: 2_000_000_000,
          afterBytes: 1_500_000_000,
        })}
      />,
    );
    expect(tiles()).toEqual([
      'Saved500 MB2.00 GB → 1.50 GB',
      'Replaced1',
      'Subtitles written2',
      'Kept original0',
      'Nothing to do0',
      'Failed0',
      'Skipped0',
    ]);
  });

  it('a run of subtitle files alone saved nothing: the saved tile is dimmed, with no sizes', () => {
    render(<RunCounts counts={counts({ done: 2, sidecarsOnly: 2, total: 2 })} />);
    const items = within(screen.getByRole('list', { name: 'Outcomes' })).getAllByRole('listitem');
    expect(items[0]?.textContent).toBe('Saved0 B');
    expect(items[0]?.className).toBe('stat-tile is-zero is-saved');
    expect(tiles()[1]).toBe('Replaced0');
  });

  it('a dry run says "Would write subtitles", apart from Would replace', () => {
    const c = counts({ dry_run: 4, sidecarsOnly: 1, dependsOnSize: 1, nothing_to_do: 1, total: 5 });
    render(<RunCounts counts={c} dryRun planOnly />);
    expect(tiles()).toEqual([
      'Would replace2',
      'Depends on size1',
      'Would write subtitles1',
      'Nothing to do1',
      'Failed0',
      'Skipped0',
    ]);
    expect(dryRunSummary(c)).toBe(
      '2 would replace · 1 depends on size · 1 would write subtitles · 1 nothing to do',
    );
  });

  it('no tile and no summary part when there are none', () => {
    const c = counts({ dry_run: 2, total: 2 });
    render(<RunCounts counts={c} dryRun planOnly />);
    expect(tiles().some((t) => t?.includes('subtitles'))).toBe(false);
    expect(dryRunSummary(c)).toBe('2 would replace · 0 depend on size · 0 nothing to do');
  });
});

describe('RunCounts: the Saved tile (#415)', () => {
  it('a real run marks its Saved tile, so a phone gives it the whole row', () => {
    render(<RunCounts counts={counts({ done: 1, total: 1, beforeBytes: 2e9, afterBytes: 1e9 })} />);
    const items = within(screen.getByRole('list', { name: 'Outcomes' })).getAllByRole('listitem');
    expect(items[0]?.classList.contains('is-saved')).toBe(true);
    expect(items.slice(1).some((t) => t.classList.contains('is-saved'))).toBe(false);
  });

  it('a dry run has no Saved tile, so no outcome takes a row of its own', () => {
    render(<RunCounts dryRun counts={counts({ dry_run: 1, total: 1 })} />);
    const items = within(screen.getByRole('list', { name: 'Outcomes' })).getAllByRole('listitem');
    expect(items.some((t) => t.classList.contains('is-saved'))).toBe(false);
  });
});
