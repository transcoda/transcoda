import { Icon, type IconName } from '../components/Icon.tsx';
import {
  estimateTag,
  isWaitingForLane,
  type Job,
  stateWord,
  type Verdict,
  verdictOf,
} from './job-text.ts';

/** One icon per verdict (screen 07's chips; cancelled and already processed are not drawn). */
export const VERDICT_ICON: Record<Verdict, IconName> = {
  running: 'state-running',
  queued: 'state-queued',
  replaced: 'check',
  kept: 'state-kept',
  noop: 'state-noop',
  skipped: 'state-skipped',
  failed: 'cross',
  dry: 'eye',
  cancelled: 'x-circle',
  already: 'check-circle',
  attention: 'alert',
  damaged: 'alert',
  sidecars: 'captions',
};

/** "Dry run": the one mark every dry-run job and run carries, so none can pass for a real one. */
/**
 * The dashed badge of a dry run: "Dry run" for a plan, "Test encode" for one that encoded and kept
 * its output (the two look different, so a plan is never taken for a measured result).
 */
export function DryRunBadge({ testEncode = false }: { testEncode?: boolean }) {
  return (
    <span className={testEncode ? 'badge badge-dry badge-test-encode' : 'badge badge-dry'}>
      <Icon name={testEncode ? 'video' : 'eye'} size={12} />
      {testEncode ? 'Test encode' : 'Dry run'}
    </span>
  );
}

/** The second chip of a job that is itself paused (its state chip stays). */
export function PausedChip() {
  return (
    <span className="job-chip is-paused">
      <Icon name="pause" size={13} />
      Paused
    </span>
  );
}

/**
 * The state chip of screen 07: icon + word, coloured from the `--st-*` tokens (`.job-chip.is-*`).
 * A dry run is a tag, not an outcome: the chip says what would have happened ("Would replace") and
 * the dashed "Dry run" badge sits beside it. A paused job gets a second "Paused" chip; its state
 * stays. A planned job waiting for its lane gets the hourglass, one waiting for approval a still
 * person-with-check; a job that is working (and not
 * paused, nor `frozen`: an encode that stands still, see `encodeStopped`) turns its icon (`.is-working`; it
 * stays still when reduced motion is asked for).
 */
export function JobStateChip({ job, frozen = false }: { job: Job; frozen?: boolean }) {
  const verdict = verdictOf(job);
  const planned = isWaitingForLane(job);
  // A result an Approval step holds: nothing works on it until a person answers.
  const waiting = job.approval != null;
  const working = verdict === 'running' && !planned && !waiting && !job.paused && !frozen;
  const icon: IconName = planned ? 'state-planned' : waiting ? 'user-check' : VERDICT_ICON[verdict];
  return (
    <span className="job-chips">
      <span className={`job-chip is-${verdict}${working ? ' is-working' : ''}`}>
        <Icon name={icon} size={13} />
        {[stateWord(job), estimateTag(job)].filter(Boolean).join(' · ')}
      </span>
      {job.dryRun ? <DryRunBadge testEncode={job.testEncode === true} /> : null}
      {job.paused ? <PausedChip /> : null}
    </span>
  );
}
