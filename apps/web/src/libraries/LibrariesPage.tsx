import type { Library, WorkflowSummary } from '@transcoda/contract';
import { runHoursSummary } from '@transcoda/shared';
import { type ReactNode, useId, useRef, useState } from 'react';
import { Link } from 'wouter';
import { api, isDefinedError, safe } from '../api/client.ts';
import { describeError } from '../api/errors.ts';
import { useCan } from '../auth/use-auth.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { Loading } from '../components/Loading.tsx';
import { RowMenu } from '../components/RowMenu.tsx';
import { useToast } from '../components/Toast.tsx';
import { useAsync } from '../hooks/use-async.ts';
import { usePageTitle } from '../lib/page-title.ts';
import { ActivateDialog } from '../workflows/ActivateDialog.tsx';
import { ActivationPill } from '../workflows/ActivationControl.tsx';
import { ErrorAlert, LibraryDialog } from './LibraryDialog.tsx';
import { useScanNow } from './use-scan-now.tsx';

/** Why Scan now is disabled: nothing feeds the library. */
const NOT_FED = 'No active workflow takes files from this library';
/** The way to feed a library (the Feeds cell's link and the disabled Dry run…'s hint). */
const ADD_INPUT = 'Add a Library input to a workflow';

/**
 * With no feeder: why, when a workflow's newest version names the library but is not active
 * ("Movie cleanup (+2 more) has a Library input but isn't active"); else ADD_INPUT.
 */
function notFedText(library: Library): string {
  const [first, ...rest] = library.namedByInactive;
  if (!first) return ADD_INPUT;
  const more = rest.length > 0 ? ` (+${rest.length} more)` : '';
  return `${first.name}${more} has a Library input but isn't active`;
}

/**
 * A path on one muted line, cut from the left when it does not fit ("…/media/movies"): the end of
 * a path names the folder. The full path is the tooltip. The LRM marks keep a leading slash where
 * it belongs under `direction: rtl`.
 */
function TailPath({ path, className }: { path: string; className: string }) {
  return (
    <span className={`mono ${className}`} title={path}>
      {`\u200e${path}\u200e`}
    </span>
  );
}

/**
 * The settings that differ from the default, one muted line each (convention 11): a recycle
 * folder other than `<root>/.transcoda-recycle` (inside the root it is shown relative to it),
 * processing hardlinked files, and a folder that is not watched. Nothing when all are default.
 */
function NonDefaultNotes({ library }: { library: Library }) {
  const notes: ReactNode[] = [];
  const recycle = library.recycleFolder;
  if (recycle !== null) {
    const inside = recycle.startsWith(`${library.path}/`)
      ? recycle.slice(library.path.length + 1)
      : recycle;
    notes.push(
      <span key="recycle" className="lib-note">
        Recycles to <TailPath path={inside} className="lib-note-path" />
      </span>,
    );
  }
  if (library.processHardlinked) {
    notes.push(
      <span key="hardlinked" className="lib-note">
        Processes hardlinked files
      </span>,
    );
  }
  if (!library.watchFolder) {
    notes.push(
      <span key="watch" className="lib-note">
        Not watched: new files are found every 15 minutes
      </span>,
    );
  }
  return notes.length > 0 ? notes : null;
}

function DeleteDialog({
  target,
  returnFocusTo,
  onClose,
  onDeleted,
}: {
  target: Library | null;
  returnFocusTo: HTMLElement | null;
  onClose(): void;
  onDeleted(library: Library): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function close() {
    setError(null);
    onClose();
  }

  async function onConfirm() {
    if (!target || pending) return;
    setError(null);
    setPending(true);
    const [err] = await safe(api.libraries.delete({ id: target.id }));
    setPending(false);
    if (!err) {
      setError(null);
      onDeleted(target);
    } else if (isDefinedError(err) && err.code === 'LIBRARY_BUSY') {
      setError('Jobs are still running in this library');
    } else setError(describeError(err).message);
  }

  return (
    <Dialog
      open={target !== null}
      tone="danger"
      title={`Delete ${target?.name ?? ''}?`}
      returnFocusTo={returnFocusTo}
      onClose={close}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={pending}>
            <Icon name="trash" size={16} />
            Delete
          </button>
        </>
      }
    >
      <p>Files on disk are not touched.</p>
      {target?.feeds ? (
        <p>{`${target.feeds.name} v${target.feeds.version} will stop receiving files.`}</p>
      ) : null}
      {error ? <ErrorAlert>{error}</ErrorAlert> : null}
    </Dialog>
  );
}

/**
 * What the upgrade to library triggers changed (migration 0008), until someone dismisses it for
 * everyone. Dismiss failing keeps the list and says so inline.
 */
function UpgradeNotices({ notices, onDismissed }: { notices: string[]; onDismissed(): void }) {
  const id = useId();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);

  async function dismiss() {
    if (pending) return;
    setFailed(false);
    setPending(true);
    const [err] = await safe(api.libraries.dismissNotices());
    setPending(false);
    if (err) setFailed(true);
    else onDismissed();
  }

  return (
    <section className="alert alert-warning lib-notices" aria-labelledby={`${id}-title`}>
      <span className="lib-notices-icon">
        <Icon name="alert" size={16} round />
      </span>
      <div className="lib-notices-body">
        <h2 id={`${id}-title`} className="lib-notices-title">
          Libraries changed when Transcoda was updated
        </h2>
        <ul>
          {notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
        {failed ? <p role="alert">Could not dismiss, try again</p> : null}
      </div>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        disabled={pending}
        onClick={() => void dismiss()}
      >
        Dismiss
      </button>
    </section>
  );
}

type Editing = { library: Library | null; key: number };

export function LibrariesPage() {
  usePageTitle('Libraries');
  // Adding, changing and removing libraries is an admin's (`libraries:write`).
  const can = useCan();
  const mayEdit = can('libraries:write');
  const libraries = useAsync(() => api.libraries.list(), []);
  const workflows = useAsync(() => api.workflows.list(), []);
  const toast = useToast();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<{ library: Library; menu: HTMLElement | null } | null>(
    null,
  );
  // Focus goes back to the row's actions button, or to "New library" once that row is gone.
  const [deleted, setDeleted] = useState(false);
  const [noticesDismissed, setNoticesDismissed] = useState(false);
  /** The workflow version "Activate vN…" in the Feeds column confirms. */
  const [activating, setActivating] = useState<{
    workflow: WorkflowSummary;
    version: number;
  } | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const opened = useRef(0);

  const list = libraries.data?.libraries;
  const notices = noticesDismissed ? [] : (libraries.data?.notices ?? []);
  const allWorkflows = workflows.data?.workflows ?? [];

  const { scanning, requestScan, requestDryRun, dryRunChoices, dialogs } = useScanNow({
    clock: libraries.data?.clock ?? null,
    workflows: allWorkflows,
    onFeederGone: () => {
      libraries.reload();
      workflows.reload();
    },
  });

  /**
   * The feeder's active version for its pill: the workflow list's (it knows whether the version
   * can run), else the library's own version, taken as runnable until the list loads.
   */
  function feederActive(feeds: NonNullable<Library['feeds']>): WorkflowSummary['active'] {
    const active = allWorkflows.find((w) => w.id === feeds.workflowId)?.active;
    if (active && active.version === feeds.version) return active;
    return { version: feeds.version, runnable: true, activatedAt: '', activatedBy: '' };
  }

  function openForm(library: Library | null) {
    opened.current += 1;
    // A fresh key per opening, so the form starts from the row (or empty) every time.
    setEditing({ library, key: opened.current });
  }

  return (
    <div className="page">
      <div className="page-head page-head-row">
        <h1>
          Libraries
          {list && list.length > 0 ? (
            <>
              {' '}
              <span className="lib-h1-count">{list.length}</span>
            </>
          ) : null}
        </h1>
        <div className="page-actions">
          {mayEdit ? (
            <button
              ref={newButton}
              type="button"
              className="btn btn-primary"
              onClick={() => openForm(null)}
            >
              <Icon name="plus" size={16} />
              New library
            </button>
          ) : null}
        </div>
      </div>

      {libraries.error ? (
        <div className="alert alert-danger" role="alert">
          <Icon name="cross" round />
          <span>Could not load the libraries: {describeError(libraries.error).message}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={libraries.reload}>
            Try again
          </button>
        </div>
      ) : null}

      {notices.length > 0 ? (
        <UpgradeNotices notices={notices} onDismissed={() => setNoticesDismissed(true)} />
      ) : null}

      {libraries.loading && !list ? <Loading /> : null}

      {list && list.length === 0 ? (
        <section className="panel lib-empty-state" aria-labelledby="lib-empty-title">
          <Icon name="libraries" size={28} />
          <h2 id="lib-empty-title">{mayEdit ? 'Add your first library' : 'No libraries yet'}</h2>
          <p>
            A library is a folder Transcoda watches. A workflow with a Library input picks up its
            files, and you can scan it or dry-run a workflow on it from this page.
            {mayEdit ? '' : ' An admin can add the first one.'}
          </p>
          {mayEdit ? (
            <button type="button" className="btn btn-primary" onClick={() => openForm(null)}>
              <Icon name="plus" size={16} />
              Add a library
            </button>
          ) : null}
        </section>
      ) : null}

      {list && list.length > 0 ? (
        <section className="panel lib-table" aria-label="Libraries">
          <table>
            <colgroup>
              <col className="lib-col-name" />
              <col />
              <col className="lib-col-feeds" />
              <col className="lib-col-actions" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Path</th>
                <th scope="col">Feeds</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((l) => {
                const choices = dryRunChoices(l);
                const hintId = `lib-${l.id}-not-fed`;
                // No feeder, but a workflow's newest version names this library: offer to activate it.
                const waiting = l.feeds ? undefined : l.namedByInactive[0];
                const waitingSummary = waiting
                  ? allWorkflows.find((w) => w.id === waiting.workflowId)
                  : undefined;
                return (
                  <tr key={l.id}>
                    <td className="lib-cell lib-name">
                      <Link
                        href={`/libraries/${encodeURIComponent(l.id)}`}
                        className="lib-name-text"
                      >
                        {l.name}
                      </Link>
                      {l.runHours?.enabled ? (
                        <span className="lib-run-hours">
                          <Icon name="clock" size={13} />
                          {runHoursSummary(l.runHours)}
                        </span>
                      ) : null}
                    </td>
                    <td className="lib-cell lib-path-cell">
                      <TailPath path={l.path} className="lib-path" />
                      <NonDefaultNotes library={l} />
                    </td>
                    {l.feeds ? (
                      <td className="lib-cell">
                        <span className="lib-feed">
                          <Link href={`/workflows/${l.feeds.workflowId}`} className="text-target">
                            {l.feeds.name}
                          </Link>{' '}
                          <ActivationPill active={feederActive(l.feeds)} />
                        </span>
                      </td>
                    ) : waiting ? (
                      <td className="lib-cell lib-feeds-waiting">
                        <span
                          title={`Library inputs naming ${l.name}: ${l.namedByInactive
                            .map((w) => `${w.name} v${w.version}`)
                            .join(', ')}`}
                        >
                          {notFedText(l)}
                        </span>{' '}
                        {!can('workflows:activate') ? null : waitingSummary ? (
                          <button
                            type="button"
                            className="lib-activate"
                            onClick={() =>
                              setActivating({ workflow: waitingSummary, version: waiting.version })
                            }
                          >
                            {`Activate v${waiting.version}…`}
                          </button>
                        ) : (
                          // The workflow list has not loaded: the editor has the same Activate.
                          <Link href={`/workflows/${waiting.workflowId}`} className="text-target">
                            {`Activate v${waiting.version}…`}
                          </Link>
                        )}
                      </td>
                    ) : (
                      <td className="lib-cell lib-feeds-none">
                        <span>—</span>{' '}
                        <Link href="/" className="text-target">
                          {ADD_INPUT}
                        </Link>
                      </td>
                    )}
                    <td className="lib-cell lib-actions">
                      {can('jobs:create') ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          aria-label={`Scan ${l.name} now`}
                          disabled={scanning !== null || l.feeds === null}
                          {...(l.feeds === null
                            ? { title: NOT_FED, 'aria-describedby': hintId }
                            : {})}
                          onClick={() => requestScan(l)}
                        >
                          {scanning === l.id ? 'Scanning…' : 'Scan now'}
                        </button>
                      ) : null}
                      {l.feeds === null ? (
                        <span id={hintId} className="sr-only">
                          {NOT_FED}
                        </span>
                      ) : null}
                      <RowMenu
                        name={l.name}
                        items={[
                          ...(can('plan') || can('jobs:create')
                            ? [
                                {
                                  label: 'Dry run…',
                                  icon: 'play' as const,
                                  disabled: choices.length === 0,
                                  hint: notFedText(l),
                                  onSelect: (menu: HTMLElement | null) => requestDryRun(l, menu),
                                },
                              ]
                            : []),
                          ...(mayEdit
                            ? [
                                {
                                  label: 'Edit',
                                  icon: 'pencil' as const,
                                  onSelect: () => openForm(l),
                                },
                                {
                                  label: 'Delete',
                                  icon: 'trash' as const,
                                  danger: true,
                                  onSelect: (menu: HTMLElement | null) => {
                                    setDeleted(false);
                                    setDeleting({ library: l, menu });
                                  },
                                },
                              ]
                            : []),
                        ]}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      {editing ? (
        <LibraryDialog
          key={editing.key}
          open
          library={editing.library}
          existingRoots={(list ?? []).map((l) => l.path)}
          clock={libraries.data?.clock ?? null}
          onClose={() => setEditing(null)}
          onSaved={(saved, created) => {
            setEditing(null);
            toast.success(
              created ? `Library ${saved.name} created` : `Library ${saved.name} saved`,
            );
            libraries.reload();
          }}
        />
      ) : null}

      {dialogs}

      {activating ? (
        <ActivateDialog
          open
          workflow={activating.workflow}
          version={activating.version}
          issues={null}
          onClose={() => setActivating(null)}
          onActivated={() => {
            setActivating(null);
            // The library now has a feeder: Feeds and Scan now follow.
            libraries.reload();
            workflows.reload();
          }}
        />
      ) : null}

      {/* Keyed by target: closing unmounts it, so focus returns to the row's actions button. */}
      <DeleteDialog
        key={deleting?.library.id ?? 'none'}
        target={deleting?.library ?? null}
        returnFocusTo={deleted ? newButton.current : (deleting?.menu ?? null)}
        onClose={() => setDeleting(null)}
        onDeleted={(l) => {
          setDeleted(true);
          setDeleting(null);
          toast.success(`Library ${l.name} deleted`);
          libraries.reload();
        }}
      />
    </div>
  );
}
