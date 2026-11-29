import { useCallback } from 'react';
import { useLocation, useSearch } from 'wouter';
import { api } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { useAsync } from '../../hooks/use-async.ts';
import type { PinnedJob } from '../ui/pinned-job.ts';

/**
 * `?job=<id>` on the editor ("Open in editor" on a past job): that job, loaded with `jobs.get`.
 * Null without the parameter. NOT_FOUND is `missing` (the job was removed); any other failure is
 * `failed`, asked again by `retry`. `unpin` drops the parameter and keeps the rest of the address
 * (a past version stays shown); it replaces the history entry, so Back does not pin it again.
 */
export function usePinnedJob(): { pinned: PinnedJob | null; retry(): void; unpin(): void } {
  const search = useSearch();
  const [location, navigate] = useLocation();
  const raw = new URLSearchParams(search).get('job');
  const jobId = raw === null || raw === '' ? null : raw;
  const { data, error, loading, reload } = useAsync(
    () => (jobId === null ? Promise.resolve(null) : api.jobs.get({ id: jobId })),
    [jobId],
  );

  const unpin = useCallback(() => {
    const params = new URLSearchParams(search);
    params.delete('job');
    const rest = params.toString();
    navigate(rest === '' ? location : `${location}?${rest}`, { replace: true });
  }, [search, location, navigate]);

  let pinned: PinnedJob | null = null;
  if (jobId !== null) {
    if (error !== undefined && !loading) {
      const failure = describeError(error);
      pinned =
        failure.code === 'NOT_FOUND'
          ? { status: 'missing', jobId }
          : { status: 'failed', jobId, message: failure.message };
    } else if (data && data.id === jobId) {
      // Only what the banner and the dry run need; the rest of the job stays on its page.
      const { id, fileName, filePath, workflowId, workflowName, workflowVersion, graph } = data;
      pinned = {
        status: 'ok',
        jobId,
        job: {
          id,
          fileName,
          filePath,
          workflowId,
          workflowName,
          workflowVersion,
          versionReadable: graph !== null,
        },
      };
    } else pinned = { status: 'loading', jobId };
  }
  return { pinned, retry: reload, unpin };
}
