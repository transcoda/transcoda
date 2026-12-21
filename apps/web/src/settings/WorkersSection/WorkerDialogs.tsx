import type { Worker, WorkerAdded } from '@transcoda/contract';
import { type SubmitEvent, useId, useState } from 'react';
import { api, safe } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { RequiredMark } from '../../components/Form.tsx';
import { Icon } from '../../components/Icon.tsx';
import { isPlainHttp } from './compose.ts';

/** The same rule as the server's (`WorkerNameSchema`). */
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/;

/** What a refused change says: the contract's words for the worker errors, else the server's. */
export function workerErrorText(err: unknown): string {
  const { code, message } = describeError(err);
  if (code === 'WORKER_NAME_TAKEN') return 'Another worker already has this name';
  if (code === 'NOT_FOUND') return 'This worker no longer exists';
  return message;
}

function DialogError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="alert alert-danger" role="alert">
      <Icon name="cross" round />
      <span>{message}</span>
    </div>
  );
}

/** Shown wherever a worker is set up while this page is open over plain HTTP. */
export function PlainHttpWarning() {
  if (!isPlainHttp(window.location.origin)) return null;
  return (
    <div className="alert alert-warning" role="status">
      <Icon name="alert" round />
      <span>
        This server is reached over plain HTTP, so the worker's token and your files cross the
        network unencrypted. Put the server behind a reverse proxy with HTTPS, or keep the worker on
        a network you trust.
      </span>
    </div>
  );
}

/** "Add worker": a name; the answer carries the worker's token, shown once. */
export function AddWorkerDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose(): void;
  onAdded(out: WorkerAdded): void;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [nameIssue, setNameIssue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    if (busy) return;
    setName('');
    setNameIssue(null);
    setError(null);
    onClose();
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > 64 || !NAME_RE.test(trimmed)) {
      setNameIssue('Use 1 to 64 letters, digits, spaces, dots, dashes or underscores');
      return;
    }
    setNameIssue(null);
    setError(null);
    setBusy(true);
    const [err, out] = await safe(api.workers.add({ name: trimmed }));
    setBusy(false);
    if (err || !out) {
      setError(workerErrorText(err));
      return;
    }
    setName('');
    onAdded(out);
  }

  return (
    <Dialog
      open={open}
      title="Add a worker"
      onClose={close}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy}>
            Add worker
          </button>
        </>
      }
    >
      <form id={`${id}-form`} className="worker-form" noValidate onSubmit={submit}>
        <p>
          The worker gets a token of its own, shown once, with a compose file to start it. The token
          works only for the worker's own calls, and only while you are an admin.
        </p>
        <div className="field">
          <label htmlFor={`${id}-name`}>
            Name
            <RequiredMark />
          </label>
          <input
            id={`${id}-name`}
            className="input"
            autoComplete="off"
            aria-required
            maxLength={64}
            aria-invalid={nameIssue ? true : undefined}
            aria-describedby={nameIssue ? `${id}-issue` : undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {nameIssue ? (
            <p id={`${id}-issue`} className="tc-field-issue">
              <Icon name="alert" size={14} round />
              {nameIssue}
            </p>
          ) : null}
        </div>
        <PlainHttpWarning />
        <DialogError message={error} />
      </form>
    </Dialog>
  );
}

/** "Remove": the danger confirmation. The token stops working and its encodes are dropped. */
export function RemoveWorkerDialog({
  worker,
  onClose,
  onRemoved,
  returnFocusTo,
}: {
  worker: Worker | null;
  onClose(): void;
  onRemoved(): void;
  returnFocusTo: HTMLElement | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    if (busy) return;
    setError(null);
    onClose();
  }

  async function confirm() {
    if (!worker) return;
    setBusy(true);
    setError(null);
    const [err] = await safe(api.workers.remove({ id: worker.id }));
    setBusy(false);
    if (err) {
      setError(workerErrorText(err));
      return;
    }
    onRemoved();
  }

  return (
    <Dialog
      open={worker !== null}
      tone="danger"
      title={worker ? `Remove ${worker.name}?` : 'Remove'}
      onClose={close}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => void confirm()}
          >
            Remove
          </button>
        </>
      }
    >
      <p>
        Its token stops working at once, and any encode it is running is dropped. To use the machine
        again, add it as a new worker.
      </p>
      <DialogError message={error} />
    </Dialog>
  );
}
