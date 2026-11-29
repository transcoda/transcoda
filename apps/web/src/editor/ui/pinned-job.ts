import type { JobDetail } from '@transcoda/contract';
import { createContext, useCallback, useContext } from 'react';

/** What the pin banner needs of the job: its file and the workflow version it ran. */
export type PinnedJobInfo = Pick<
  JobDetail,
  'id' | 'fileName' | 'filePath' | 'workflowId' | 'workflowName' | 'workflowVersion'
> & {
  /** The version it ran can still be read (its job page draws it): "Open vN" can go there. */
  versionReadable: boolean;
};

export type PinnedJob =
  | { status: 'loading'; jobId: string }
  | { status: 'ok'; jobId: string; job: PinnedJobInfo }
  | { status: 'missing'; jobId: string }
  | { status: 'failed'; jobId: string; message: string };

/**
 * The past job whose file the editor's dry runs go to (`?job=<id>`, from "Open in editor" on its
 * job page), or null. The editor's own links to another version or a sub-workflow keep it, so the
 * file stays pinned while you move between them.
 */
export const PinnedJobContext = createContext<string | null>(null);

/** `href` with `job=<jobId>` in its query; unchanged when `jobId` is null. */
export function withJob(href: string, jobId: string | null): string {
  if (jobId === null) return href;
  const at = href.indexOf('?');
  const path = at < 0 ? href : href.slice(0, at);
  const params = new URLSearchParams(at < 0 ? '' : href.slice(at + 1));
  params.set('job', jobId);
  return `${path}?${params.toString()}`;
}

/** `withJob` with the editor's pinned job: for a link that should keep the file pinned. */
export function usePinHref(): (href: string) => string {
  const jobId = useContext(PinnedJobContext);
  return useCallback((href: string) => withJob(href, jobId), [jobId]);
}
