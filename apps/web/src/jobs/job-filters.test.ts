import { JOB_STATES, type JobState } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { FILTERS, type FilterCounts, filterCount } from './job-filters.ts';

const byLabel = (label: string) => {
  const f = FILTERS.find((x) => x.label === label);
  if (!f) throw new Error(`no filter ${label}`);
  return f;
};

const stateCounts = (over: Partial<Record<JobState, number>>) =>
  ({ ...Object.fromEntries(JOB_STATES.map((s) => [s, 0])), ...over }) as Record<JobState, number>;

const answer = (over: Partial<FilterCounts> = {}): FilterCounts => ({
  counts: stateCounts({ done: 5, dry_run: 4, kept_original: 1 }),
  problemCount: 2,
  dependsOnSizeCount: 1,
  awaitingApprovalCount: 0,
  sidecarsOnlyCount: { done: 2, dryRun: 3 },
  pausedCount: 0,
  ...over,
});

describe('FILTERS', () => {
  it('the chip set in order, Paused by flag', () => {
    expect(FILTERS.map((f) => f.label)).toEqual([
      'All',
      'Running',
      'Queued',
      'Replaced',
      'Subtitles written',
      'Kept original',
      'Nothing to do',
      'Skipped',
      'Failed',
      'Would replace',
      'Would write subtitles',
      'Depends on size',
      'Waiting for approval',
      'Canceled',
      'Needs attention',
      'Paused',
    ]);
    expect(byLabel('Waiting for approval')).toEqual({
      label: 'Waiting for approval',
      states: [],
      awaitingApproval: true,
    });
    expect(byLabel('Depends on size')).toEqual({
      label: 'Depends on size',
      states: ['dry_run'],
      dependsOnSize: true,
    });
    expect(FILTERS[0]?.states).toEqual([]);
    expect(FILTERS.at(-1)?.paused).toBe(true);
    expect(byLabel('Needs attention')).toEqual({
      label: 'Needs attention',
      states: [],
      problems: true,
    });
  });

  it('Replaced and Would replace leave out the jobs that only write subtitle files (#366)', () => {
    expect(byLabel('Replaced')).toEqual({
      label: 'Replaced',
      states: ['done'],
      sidecarsOnly: false,
    });
    expect(byLabel('Subtitles written')).toEqual({
      label: 'Subtitles written',
      states: ['done'],
      sidecarsOnly: true,
    });
    expect(byLabel('Would replace')).toEqual({
      label: 'Would replace',
      states: ['dry_run'],
      sidecarsOnly: false,
    });
    expect(byLabel('Would write subtitles')).toEqual({
      label: 'Would write subtitles',
      states: ['dry_run'],
      sidecarsOnly: true,
    });
  });
});

describe('filterCount', () => {
  it('splits done and dry_run into replaces and subtitle files alone', () => {
    const c = answer();
    expect(filterCount(byLabel('Replaced'), c)).toBe(3);
    expect(filterCount(byLabel('Subtitles written'), c)).toBe(2);
    expect(filterCount(byLabel('Would replace'), c)).toBe(1);
    expect(filterCount(byLabel('Would write subtitles'), c)).toBe(3);
    // All still counts every job once.
    expect(filterCount(byLabel('All'), c)).toBe(10);
    expect(filterCount(byLabel('Kept original'), c)).toBe(1);
  });

  it('reads the flag counts as the server gave them', () => {
    const c = answer({ pausedCount: 4 });
    expect(filterCount(byLabel('Needs attention'), c)).toBe(2);
    expect(filterCount(byLabel('Depends on size'), c)).toBe(1);
    expect(filterCount(byLabel('Waiting for approval'), c)).toBe(0);
    expect(filterCount(byLabel('Paused'), c)).toBe(4);
  });

  it('is unknown before the list loads; without subtitle counts, nothing is taken out', () => {
    expect(filterCount(byLabel('Replaced'), answer({ counts: null }))).toBeNull();
    const old = answer({ sidecarsOnlyCount: null });
    expect(filterCount(byLabel('Replaced'), old)).toBe(5);
    expect(filterCount(byLabel('Subtitles written'), old)).toBe(0);
  });
});
