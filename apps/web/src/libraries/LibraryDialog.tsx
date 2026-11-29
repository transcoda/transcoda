import type { Library } from '@transcoda/contract';
import { type SubmitEvent, useId, useState } from 'react';
import { api, isDefinedError, safe } from '../api/client.ts';
import { describeError } from '../api/errors.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Disclosure } from '../components/Disclosure.tsx';
import { FolderPicker } from '../components/FolderPicker.tsx';
import { DisabledReason, RequiredMark } from '../components/Form.tsx';
import { Icon } from '../components/Icon.tsx';
import { DEFAULT_RUN_HOURS, RunHoursCard, type ServerClock } from './RunHoursCard.tsx';

type FieldErrors = Partial<Record<'name' | 'path' | 'recycle', string>>;

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function ErrorAlert({ children }: { children: string }) {
  return (
    <div className="alert alert-danger" role="alert">
      <Icon name="cross" round />
      <span>{children}</span>
    </div>
  );
}

/** A labelled on/off switch row (a real button with role switch; the row is the 44 px target). */
function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  /** Visible explanation under the row, announced as the switch's description. */
  hint?: string;
  checked: boolean;
  onChange(on: boolean): void;
}) {
  const id = useId();
  return (
    <div className="lib-switch-field">
      <div className="lib-switch-row">
        <span id={id} className="lib-switch-label">
          {label}
        </span>
        <button
          type="button"
          role="switch"
          className="tc-switch"
          aria-checked={checked}
          aria-labelledby={id}
          {...(hint ? { 'aria-describedby': `${id}-hint` } : {})}
          onClick={() => onChange(!checked)}
        >
          <span className="tc-switch-knob" />
        </button>
      </div>
      {hint ? (
        <span id={`${id}-hint`} className="field-hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

const HARDLINK_HINT =
  'Off: files with more than one hard link (a download still seeding, say) are skipped. ' +
  'On: they are processed, which breaks the link, so both copies use disk space.';

const WATCH_HINT =
  'Transcoda checks every library with an active workflow for new files every 15 minutes. ' +
  'On: a new file in the folder starts that check as soon as it has finished copying. ' +
  'A network share (NFS, SMB) that another machine writes to sends no notice, so it waits for the 15-minute check.';

const FULL_DECODE_HINT =
  'Off: a new file is checked at its start, its end and about ten spots before it replaces the ' +
  'original. On: the whole file is decoded, which catches more but takes about as long as playing it.';

/**
 * Create (`library` null) or edit one library. The root path cannot change after create (the
 * engine has no such update); errors stay inside the dialog, next to the field they concern.
 */
export function LibraryDialog({
  open,
  library,
  initialPath = '',
  existingRoots,
  clock,
  onClose,
  onSaved,
}: {
  open: boolean;
  library: Library | null;
  /** New library only: the path the form starts with (a folder another page found outside every library). */
  initialPath?: string;
  /** The server's clock from the list (run hours are in its time zone); null when unknown. */
  clock: ServerClock | null;
  /** The libraries' root paths: the folder picker starts beside the first one. */
  existingRoots: string[];
  onClose(): void;
  onSaved(saved: Library, created: boolean): void;
}) {
  const id = useId();
  const [name, setName] = useState(library?.name ?? '');
  const [path, setPath] = useState(library?.path ?? initialPath);
  const [customRecycle, setCustomRecycle] = useState(library?.recycleFolder != null);
  const [recycle, setRecycle] = useState(library?.recycleFolder ?? '');
  const [hardlinked, setHardlinked] = useState(library?.processHardlinked ?? false);
  const [fullDecode, setFullDecode] = useState(library?.verifyFullDecode ?? false);
  const [watching, setWatching] = useState(library?.watchFolder ?? true);
  const [runHours, setRunHours] = useState(library?.runHours ?? DEFAULT_RUN_HOURS);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [picking, setPicking] = useState(false);

  const editing = library !== null;
  const describedBy = (field: keyof FieldErrors, hint?: string) =>
    [hint, errors[field] ? `${id}-${field}-error` : undefined].filter(Boolean).join(' ') ||
    undefined;

  /** What still blocks Save or Create (the one-line reason under the disabled button). */
  function missingText(
    nameValue: string,
    pathValue: string | null,
    recycleValue: string | null,
  ): string | null {
    const needs: string[] = [];
    if (!nameValue.trim()) needs.push('a name');
    if (pathValue !== null) {
      if (!pathValue.trim()) needs.push('a path');
      else if (!pathValue.trim().startsWith('/')) needs.push('an absolute path (it starts with /)');
    }
    if (recycleValue !== null && !recycleValue.trim()) needs.push('a recycle folder');
    if (needs.length === 0) return null;
    const last = needs.pop();
    return `Enter ${needs.length > 0 ? `${needs.join(', ')} and ` : ''}${last}`;
  }

  function check(): FieldErrors {
    const found: FieldErrors = {};
    if (!name.trim()) found.name = 'Enter a name';
    if (!editing) {
      if (!path.trim()) found.path = 'Enter a path';
      else if (!path.trim().startsWith('/')) {
        found.path = 'Enter an absolute path (it starts with /)';
      }
    }
    if (customRecycle && !recycle.trim()) {
      found.recycle = 'Enter a folder, or keep the default';
    }
    return found;
  }

  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    // React bubbles a submit through portals: a page that opens this dialog from inside its own
    // form (the Plugins page) must not see it as its own submit.
    e.stopPropagation();
    if (pending) return;
    setFailure(null);
    const found = check();
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const options = {
      name: name.trim(),
      recycleFolder: customRecycle ? recycle.trim() : null,
      processHardlinked: hardlinked,
      verifyFullDecode: fullDecode,
      watchFolder: watching,
      // Sent once set: a library that never had run hours and still has none sends nothing.
      ...(library?.runHours != null || runHours.enabled ? { runHours } : {}),
    };
    setPending(true);
    const [err, saved] = library
      ? await safe(api.libraries.update({ id: library.id, ...options }))
      : await safe(api.libraries.create({ ...options, path: path.trim() }));
    setPending(false);
    if (!err && saved) {
      onSaved(saved, !editing);
      return;
    }
    if (isDefinedError(err) && err.code === 'LIBRARY_PATH_INVALID') {
      const { reason } = err.data;
      // The root cannot change on edit, so there the reason is always the recycle folder's.
      if (editing || /recycle folder/i.test(reason)) setErrors({ recycle: capitalise(reason) });
      else setErrors({ path: `This path cannot be used: ${reason}` });
    } else if (isDefinedError(err) && err.code === 'NOT_FOUND') {
      setFailure('This library no longer exists. Close and reload the list.');
    } else {
      setFailure(describeError(err).message);
    }
  }

  const typed = path.trim();
  const first = existingRoots[0];
  const pickerStart = typed.startsWith('/')
    ? typed
    : first
      ? first.slice(0, first.lastIndexOf('/')) || '/'
      : '/';
  const formId = `${id}-form`;
  const missing = missingText(name, editing ? null : path, customRecycle ? recycle : null);
  const reasonId = `${id}-reason`;
  // Advanced: how many of its options are off their default. A library being edited that has some
  // opens with it open, so its own choices are in view.
  const changed = [customRecycle, hardlinked, fullDecode, !watching].filter(Boolean).length;
  return (
    <Dialog
      open={open}
      title={library ? `Edit ${library.name}` : 'New library'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form={formId}
            className="btn btn-primary"
            // Disabled until every required field is valid; the reason shows under the button.
            disabled={pending || missing !== null}
            {...(missing ? { 'aria-describedby': reasonId } : {})}
          >
            {editing ? 'Save' : 'Create library'}
          </button>
          {missing ? <DisabledReason id={reasonId}>{missing}</DisabledReason> : null}
        </>
      }
    >
      <form id={formId} className="lib-form" noValidate onSubmit={onSubmit}>
        {failure ? <ErrorAlert>{failure}</ErrorAlert> : null}
        <div className="field">
          <label htmlFor={`${id}-name`}>
            Name
            <RequiredMark />
          </label>
          <input
            id={`${id}-name`}
            aria-required
            className="input"
            maxLength={120}
            value={name}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={describedBy('name')}
            onChange={(e) => setName(e.target.value)}
          />
          {errors.name ? (
            <span id={`${id}-name-error`} className="lib-field-error">
              {errors.name}
            </span>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor={`${id}-path`}>
            Path
            {editing ? null : <RequiredMark />}
          </label>
          <div className="lib-path-row">
            <input
              id={`${id}-path`}
              aria-required={editing ? undefined : true}
              className="input mono"
              value={path}
              disabled={editing}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={errors.path ? true : undefined}
              aria-describedby={describedBy('path', `${id}-path-hint`)}
              onChange={(e) => setPath(e.target.value)}
            />
            {editing ? null : (
              <button
                type="button"
                className="btn btn-secondary lib-path-browse"
                aria-label="Browse folders"
                title="Browse folders"
                onClick={() => setPicking(true)}
              >
                <Icon name="folder" size={16} />
              </button>
            )}
          </div>
          <span id={`${id}-path-hint`} className="field-hint">
            {editing
              ? 'The path cannot change. Create another library for a different folder.'
              : 'An absolute folder on the server'}
          </span>
          {errors.path ? (
            <span id={`${id}-path-error`} className="lib-field-error">
              {errors.path}
            </span>
          ) : null}
        </div>
        <RunHoursCard value={runHours} onChange={setRunHours} clock={clock} />
        {/* Set once and rarely changed: closed unless a value is off its default or has a problem. */}
        <Disclosure
          title="Advanced"
          className="lib-advanced"
          meta={changed > 0 ? `${changed} changed` : null}
          defaultOpen={editing && changed > 0}
          reveal={errors.recycle !== undefined}
        >
          <fieldset className="lib-recycle">
            <legend>Recycle folder</legend>
            <label className="lib-radio">
              <input
                type="radio"
                name={`${id}-recycle`}
                checked={!customRecycle}
                onChange={() => {
                  setCustomRecycle(false);
                  setErrors(({ recycle: _, ...rest }) => rest);
                }}
              />
              <span>In the library (default)</span>
            </label>
            <label className="lib-radio">
              <input
                type="radio"
                name={`${id}-recycle`}
                checked={customRecycle}
                onChange={() => setCustomRecycle(true)}
              />
              <span>Custom path</span>
            </label>
            {customRecycle ? (
              <>
                <input
                  className="input mono"
                  aria-label="Custom recycle folder"
                  value={recycle}
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={errors.recycle ? true : undefined}
                  aria-describedby={describedBy('recycle', `${id}-recycle-hint`)}
                  onChange={(e) => setRecycle(e.target.value)}
                />
                <span id={`${id}-recycle-hint`} className="field-hint">
                  A folder inside the library. A relative path starts at the library folder.
                </span>
              </>
            ) : null}
            {errors.recycle ? (
              <span id={`${id}-recycle-error`} className="lib-field-error">
                {errors.recycle}
              </span>
            ) : null}
          </fieldset>
          <SwitchRow
            label="Watch the folder for new files"
            hint={WATCH_HINT}
            checked={watching}
            onChange={setWatching}
          />
          <SwitchRow
            label="Process hardlinked files"
            hint={HARDLINK_HINT}
            checked={hardlinked}
            onChange={setHardlinked}
          />
          <SwitchRow
            label="Verify by decoding the whole file (slower)"
            hint={FULL_DECODE_HINT}
            checked={fullDecode}
            onChange={setFullDecode}
          />
        </Disclosure>
      </form>
      {editing ? null : (
        <FolderPicker
          open={picking}
          start={pickerStart}
          onChoose={(chosen) => {
            setPath(chosen);
            setErrors(({ path: _, ...rest }) => rest);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </Dialog>
  );
}
