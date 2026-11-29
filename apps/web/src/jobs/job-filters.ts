// The Jobs page's filter chips and the count each one shows, over one `jobs.list` answer.
import type { JobsListOutput } from '@transcoda/contract';
import { type JobState, RUNNING_JOB_STATES } from '@transcoda/shared';
import { APPROVAL_WORD, VERDICT_WORD, WOULD_WRITE_SUBTITLES } from './job-text.ts';

export interface JobFilter {
  label: string;
  states: JobState[];
  paused?: true;
  /** Only jobs with problems (a `done` job whose finish steps went wrong). */
  problems?: true;
  /** Only plan-only dry runs whose size gate decides after encoding (#41). */
  dependsOnSize?: true;
  /** Only jobs whose result an Approval step holds for a person. */
  awaitingApproval?: true;
  /**
   * true: only jobs that wrote (or would write) subtitle files alone and kept the video; false:
   * every job of `states` but those, so Replaced and Would replace count only replaces.
   */
  sidecarsOnly?: boolean;
}

/**
 * The filter chips in order. `states: []` is "All" (no state filter); "Paused" is the paused flag
 * over the active states (client-side: the API filters by state only).
 */
export const FILTERS: readonly JobFilter[] = [
  { label: 'All', states: [] },
  { label: 'Running', states: [...RUNNING_JOB_STATES] },
  { label: 'Queued', states: ['queued'] },
  { label: 'Replaced', states: ['done'], sidecarsOnly: false },
  { label: VERDICT_WORD.sidecars, states: ['done'], sidecarsOnly: true },
  { label: 'Kept original', states: ['kept_original'] },
  { label: 'Nothing to do', states: ['nothing_to_do'] },
  { label: 'Skipped', states: ['skipped'] },
  { label: 'Failed', states: ['failed'] },
  // A dry run is a tag on every outcome; these chips are the outcomes only a dry run has, worded
  // as every page words them (a dry run that would do nothing counts under Nothing to do).
  { label: 'Would replace', states: ['dry_run'], sidecarsOnly: false },
  { label: WOULD_WRITE_SUBTITLES, states: ['dry_run'], sidecarsOnly: true },
  { label: 'Depends on size', states: ['dry_run'], dependsOnSize: true },
  { label: APPROVAL_WORD, states: [], awaitingApproval: true },
  { label: 'Canceled', states: ['cancelled'] },
  { label: 'Needs attention', states: [], problems: true },
  { label: 'Paused', states: ['queued', ...RUNNING_JOB_STATES], paused: true },
];

/** What the list answered for the chips' counts (null: not loaded yet). */
export interface FilterCounts {
  counts: Record<JobState, number> | null;
  problemCount: number | null;
  dependsOnSizeCount: number | null;
  awaitingApprovalCount: number | null;
  sidecarsOnlyCount: JobsListOutput['sidecarsOnlyCount'] | null;
  pausedCount: number;
}

/** The count a chip shows, or null while it is unknown. */
export function filterCount(f: JobFilter, c: FilterCounts): number | null {
  if (f.paused) return c.pausedCount;
  if (f.problems) return c.problemCount;
  if (f.dependsOnSize) return c.dependsOnSizeCount;
  if (f.awaitingApproval) return c.awaitingApprovalCount;
  if (!c.counts) return null;
  const counts = c.counts;
  const keys = (f.states.length > 0 ? f.states : Object.keys(counts)) as JobState[];
  const total = keys.reduce((sum, s) => sum + (counts[s] ?? 0), 0);
  if (f.sidecarsOnly === undefined) return total;
  const sidecars = c.sidecarsOnlyCount;
  if (!sidecars) return f.sidecarsOnly ? 0 : total;
  const part = keys.reduce(
    (sum, s) => sum + (s === 'done' ? sidecars.done : s === 'dry_run' ? sidecars.dryRun : 0),
    0,
  );
  return f.sidecarsOnly ? part : Math.max(0, total - part);
}
