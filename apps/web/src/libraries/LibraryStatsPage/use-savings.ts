import type { LibrarySavingsOutput } from '@transcoda/contract';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { useAsync } from '../../hooks/use-async.ts';

/** How often a running estimate is read again. */
export const SAVINGS_POLL_MS = 1000;

/**
 * The library's likely-savings estimate and the workflows it can be made for: read on mount,
 * read again every second while an estimate runs (it walks in the background on the server),
 * started and canceled here. `failure` is why the last start or cancel was refused.
 */
export function useSavings(libraryId: string): {
  data: LibrarySavingsOutput | undefined;
  error: unknown;
  reload(): void;
  start(workflowId: string): Promise<void>;
  cancel(): Promise<void>;
  busy: boolean;
  failure: string | null;
} {
  const state = useAsync(() => api.libraries.savings({ id: libraryId }), [libraryId]);
  const { data, reload } = state;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const running = data?.estimate?.state === 'running';

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(reload, SAVINGS_POLL_MS);
    return () => clearInterval(timer);
  }, [running, reload]);

  const act = useCallback(
    async (call: () => Promise<unknown>) => {
      setBusy(true);
      setFailure(null);
      try {
        await call();
      } catch (err) {
        setFailure(describeError(err).message);
      } finally {
        setBusy(false);
        reload();
      }
    },
    [reload],
  );
  const start = useCallback(
    (workflowId: string) => act(() => api.libraries.estimateSavings({ id: libraryId, workflowId })),
    [act, libraryId],
  );
  const cancel = useCallback(
    () => act(() => api.libraries.cancelSavings({ id: libraryId })),
    [act, libraryId],
  );
  return { data, error: state.error, reload, start, cancel, busy, failure };
}
