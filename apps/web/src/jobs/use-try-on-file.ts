import { createElement, type JSX, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { api, isDefinedError, safe } from '../api/client.ts';
import { describeError } from '../api/errors.ts';
import { useToast } from '../components/Toast.tsx';
import { FilePicker } from './FilePicker.tsx';

export const FIX_ERRORS_FIRST = 'Fix the errors first';

/**
 * The header button's word: a dirty draft is saved before the dry run; with a file pinned (a past
 * job's, "Open in editor") the dry run goes straight to that file.
 */
export function tryLabel(
  dirty: boolean,
  pinned = false,
): 'Save, then try' | 'Dry run again' | 'Dry run on a file' {
  if (dirty) return 'Save, then try';
  return pinned ? 'Dry run again' : 'Dry run on a file';
}

/** `?node=<id>` on the job page: the node "Try this node" was asked from. */
export function useNodeParam(): string | null {
  const search = useSearch();
  const node = new URLSearchParams(search).get('node');
  return node === null || node === '' ? null : node;
}

/** The file every dry run goes to without asking: a past job's (`?job=<id>` in the editor). */
export interface PinnedFile {
  path: string;
  name: string;
}

/** Why the pinned file could not be dry run, as the editor's pin banner says it. */
export function pinnedRefusal(name: string, reason: string): string {
  return reason === 'not found' ? `${name} is no longer there` : `Can't dry run ${name}: ${reason}`;
}

/**
 * "Dry run on a file" / "Try this node" / "Dry run another file": opens the file picker (title
 * "Dry run <name> on a file"); on a pick a dirty draft is saved first (`save()` answers false when it
 * did not save: the editor already shows why, and nothing is queued), then
 * `jobs.queue({ path, workflowId, dryRun: true })` (plus `workflowVersion` when `workflow.version`
 * is set: a past version) and the job page, with `?node=<id>` when a node asked; a folder that queued more than one file opens the run summary (`/runs/:runId`)
 * instead. PATH_REJECTED and other failures answer the picker (shown under its path input);
 * WORKFLOW_INVALID closes it with the toast "Fix the errors first".
 *
 * With `pinned`, `open` skips the picker and dry runs that file, with `force` (the file already
 * ran: this is a deliberate run again, like "Dry run again" on its job). A refusal is `pinError`
 * (the pin banner shows it); `choose` opens the picker anyway. `running` is true while it queues.
 */
export function useTryOnFile(
  workflow: { id: string; name: string; version?: number },
  opts: { dirty: boolean; save(): Promise<boolean>; pinned?: PinnedFile | null },
): {
  open(nodeId?: string): void;
  choose(nodeId?: string): void;
  element: JSX.Element;
  pinError: string | null;
  running: boolean;
} {
  const toast = useToast();
  const [, navigate] = useLocation();
  const [target, setTarget] = useState<{ nodeId: string | undefined } | null>(null);
  /** The last refusal of a pinned dry run, with the path it was for. */
  const [refusal, setRefusal] = useState<{ path: string; message: string } | null>(null);
  const [running, setRunning] = useState(false);
  const latest = useRef(opts);
  latest.current = opts;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Another pinned file starts without the last one's refusal.
  const pinError = refusal !== null && refusal.path === opts.pinned?.path ? refusal.message : null;

  /**
   * Saves a dirty draft, queues the dry run and opens what it queued. Answers why the path was
   * refused, or null when it is done (queued, or the save or the workflow said why already).
   */
  async function start(path: string, nodeId: string | undefined, force: boolean) {
    if (latest.current.dirty) {
      const saved = await latest.current.save();
      if (!alive.current || !saved) return null;
    }
    const [err, out] = await safe(
      api.jobs.queue({
        path,
        workflowId: workflow.id,
        dryRun: true,
        ...(force ? { force: true } : {}),
        ...(workflow.version !== undefined ? { workflowVersion: workflow.version } : {}),
      }),
    );
    if (!alive.current) return null;
    if (err) {
      if (isDefinedError(err) && err.code === 'PATH_REJECTED') return err.data.reason;
      if (isDefinedError(err) && err.code === 'WORKFLOW_INVALID') {
        toast.error(FIX_ERRORS_FIRST);
        return null;
      }
      return describeError(err).message;
    }
    const jobId = out.jobIds[0];
    if (jobId === undefined) return 'No media file to try there';
    // A folder that queued several files opens their run summary; one file opens its job.
    if (out.jobIds.length > 1) navigate(`/runs/${out.runId}`);
    else navigate(`/jobs/${jobId}${nodeId ? `?node=${encodeURIComponent(nodeId)}` : ''}`);
    return null;
  }
  const startRef = useRef(start);
  startRef.current = start;

  const runningRef = useRef(false);
  const open = useCallback((nodeId?: string) => {
    const pinned = latest.current.pinned;
    if (!pinned) {
      setTarget({ nodeId });
      return;
    }
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setRefusal(null);
    void startRef.current(pinned.path, nodeId, true).then((refused) => {
      runningRef.current = false;
      if (!alive.current) return;
      setRunning(false);
      if (refused !== null) {
        setRefusal({ path: pinned.path, message: pinnedRefusal(pinned.name, refused) });
      }
    });
  }, []);
  const choose = useCallback((nodeId?: string) => setTarget({ nodeId }), []);
  const close = useCallback(() => setTarget(null), []);

  async function onPick(path: string): Promise<string | null> {
    const refused = await start(path, target?.nodeId, false);
    if (!alive.current) return null;
    if (refused === null) setTarget(null);
    return refused;
  }

  const element = createElement(FilePicker, {
    open: target !== null,
    title: `Dry run ${workflow.name} on a file`,
    onPick,
    onClose: close,
  });
  return { open, choose, element, pinError, running };
}
