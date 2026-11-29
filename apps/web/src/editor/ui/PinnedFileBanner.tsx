import type { WorkflowSummary } from '@transcoda/contract';
import { GuardedLink } from '../../lib/navigation.tsx';
import { Banner } from './CanvasBanner.tsx';
import { type PinnedJob, type PinnedJobInfo, withJob } from './pinned-job.ts';

/**
 * Which version the pinned job ran, next to the one on the canvas: "It ran v3; you're editing v5,
 * the newest." Another workflow's job says which workflow it ran through instead.
 */
export function pinnedVersionText(
  job: Pick<PinnedJobInfo, 'workflowId' | 'workflowName' | 'workflowVersion'>,
  workflowId: string,
  shown: number,
  past: boolean,
): string {
  if (job.workflowId !== workflowId) return `It ran through ${job.workflowName}.`;
  const ran = job.workflowVersion;
  if (ran === shown) {
    return past
      ? `You're viewing v${shown}, the version it ran.`
      : `It ran v${shown}, the version you're editing.`;
  }
  return past
    ? `It ran v${ran}; you're viewing v${shown}.`
    : `It ran v${ran}; you're editing v${shown}, the newest.`;
}

/**
 * The banner over the canvas while a past job's file is pinned (`?job=<id>`, "Open in editor" on
 * its job page): which file every dry run here uses, from which job, and which version that job
 * ran next to the one shown, with "Open vN" to look at that version (where "Restore as new
 * version" starts a draft from it) and "Unpin". When a dry run on the file is refused (the file
 * is gone), that reason with "Choose a file". In a sub-workflow, which never dry runs alone: the
 * workflow the file ran through, and the way back to it with the file still pinned. Nothing while
 * the job loads.
 */
export function PinnedFileBanner({
  pinned,
  workflow,
  shown,
  past,
  pinError,
  onChoose,
  onRetry,
  onUnpin,
}: {
  pinned: PinnedJob;
  workflow: Pick<WorkflowSummary, 'id' | 'kind' | 'currentVersion'>;
  /** The version on the canvas. */
  shown: number;
  /** A past version is shown (`?version=N`): you're viewing it, not editing. */
  past: boolean;
  /** Why the last dry run on the pinned file was refused. */
  pinError: string | null;
  onChoose(): void;
  onRetry(): void;
  onUnpin(): void;
}) {
  const unpin = (
    <button type="button" className="canvas-banner-action" onClick={onUnpin}>
      Unpin
    </button>
  );
  if (pinned.status === 'loading') return null;
  if (pinned.status === 'missing') {
    return (
      <Banner tone="warning">
        <span>The job this file was pinned from no longer exists.</span>
        {unpin}
      </Banner>
    );
  }
  if (pinned.status === 'failed') {
    return (
      <Banner tone="danger">
        <span>{`Could not load the pinned job: ${pinned.message}`}</span>
        <div className="canvas-banner-actions">
          <button type="button" className="canvas-banner-action" onClick={onRetry}>
            Try again
          </button>
          {unpin}
        </div>
      </Banner>
    );
  }
  const { job } = pinned;
  const file = (
    <GuardedLink href={`/jobs/${encodeURIComponent(job.id)}`} className="mono">
      {job.fileName}
    </GuardedLink>
  );
  if (workflow.kind === 'subworkflow') {
    return (
      <Banner tone="info" live={false}>
        <span>
          {file}
          {` ran through ${job.workflowName}. A sub-workflow dry runs inside the workflow that uses it: save here, then update its Run sub-workflow node in ${job.workflowName} and dry run there.`}
        </span>
        <div className="canvas-banner-actions">
          <GuardedLink
            href={withJob(`/workflows/${encodeURIComponent(job.workflowId)}`, job.id)}
            className="canvas-banner-action"
          >
            {`Back to ${job.workflowName}`}
          </GuardedLink>
          {unpin}
        </div>
      </Banner>
    );
  }
  if (pinError !== null) {
    return (
      <Banner tone="warning">
        <span>{`${pinError}. Choose another file to dry run.`}</span>
        <div className="canvas-banner-actions">
          <button type="button" className="canvas-banner-action" onClick={onChoose}>
            Choose a file
          </button>
          {unpin}
        </div>
      </Banner>
    );
  }
  const ran = job.workflowVersion;
  const openRan = job.workflowId === workflow.id && ran !== shown && job.versionReadable;
  const ranHref =
    ran === workflow.currentVersion
      ? `/workflows/${encodeURIComponent(workflow.id)}`
      : `/workflows/${encodeURIComponent(workflow.id)}?version=${ran}`;
  return (
    <Banner tone="info" live={false}>
      <span>
        {'Dry runs use '}
        {file}
        {`, from its job. ${pinnedVersionText(job, workflow.id, shown, past)}`}
      </span>
      <div className="canvas-banner-actions">
        {openRan && (
          <GuardedLink href={withJob(ranHref, job.id)} className="canvas-banner-action">
            {`Open v${ran}`}
          </GuardedLink>
        )}
        {unpin}
      </div>
    </Banner>
  );
}
