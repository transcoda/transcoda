import type { Worker, WorkerAdded } from '@transcoda/contract';
import { useState } from 'react';
import { api, safe } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { Icon } from '../../components/Icon.tsx';
import { Loading } from '../../components/Loading.tsx';
import { useAsync } from '../../hooks/use-async.ts';
import { AddWorkerDialog, RemoveWorkerDialog, workerErrorText } from './WorkerDialogs.tsx';
import { WorkerReveal } from './WorkerReveal.tsx';
import { WorkersTable } from './WorkersTable.tsx';

/**
 * Settings → Workers (admins only): the machines that run encodes for this server, with their
 * state, version, GPUs, slots, current jobs and when they last called. Add a worker (its token and
 * a compose file are shown once), disable or enable one, remove one (its token is revoked).
 */
export function WorkersSection() {
  const { data, error: loadError, loading, reload } = useAsync(() => api.workers.list(), []);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<WorkerAdded | null>(null);
  const [removing, setRemoving] = useState<Worker | null>(null);
  const [menuButton, setMenuButton] = useState<HTMLButtonElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = new Date();

  async function setEnabled(w: Worker, enabled: boolean) {
    setError(null);
    const [err] = await safe(api.workers.setEnabled({ id: w.id, enabled }));
    if (err) {
      setError(`Could not ${enabled ? 'enable' : 'disable'} ${w.name}: ${workerErrorText(err)}`);
    }
    reload();
  }

  return (
    <div className="workers">
      <p className="section-intro">
        A worker is another machine that runs encodes for this server. It gets the file from here,
        encodes it and sends the result back; this server verifies the result and is the only one
        that writes to your libraries.
      </p>

      <div className="workers-head">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setError(null);
            setAdding(true);
          }}
        >
          <Icon name="plus" size={16} />
          Add worker
        </button>
      </div>

      {error ? (
        <div className="alert alert-danger" role="alert">
          <Icon name="cross" round />
          <span>{error}</span>
        </div>
      ) : null}

      {added ? (
        // Keyed by the worker, so "Copied" never carries over to a newer one.
        <WorkerReveal
          key={added.worker.id}
          added={added}
          serverVersion={data?.serverVersion ?? ''}
          onDone={() => setAdded(null)}
        />
      ) : null}

      {loadError ? (
        <div className="workers-load-failed">
          <div className="alert alert-danger" role="alert">
            <Icon name="cross" round />
            <span>{`Could not load the workers: ${describeError(loadError).message}`}</span>
          </div>
          <button type="button" className="btn btn-secondary" onClick={reload}>
            Try again
          </button>
        </div>
      ) : null}
      {loadError && !data ? null : loading && !data ? (
        <Loading />
      ) : data && data.workers.length > 0 ? (
        <WorkersTable
          workers={data.workers}
          now={now}
          actions={{
            setEnabled: (w, enabled) => void setEnabled(w, enabled),
            remove: (w, b) => {
              setError(null);
              setMenuButton(b);
              setRemoving(w);
            },
          }}
        />
      ) : data ? (
        <div className="panel workers-empty">
          <Icon name="server" />
          <div>
            <p className="workers-empty-title">No workers yet</p>
            <p>
              A worker runs the same image as this server, version {data.serverVersion}, and needs
              no access to your libraries.
            </p>
          </div>
        </div>
      ) : null}

      <AddWorkerDialog
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(out) => {
          setAdding(false);
          setAdded(out);
          reload();
        }}
      />
      <RemoveWorkerDialog
        worker={removing}
        returnFocusTo={menuButton}
        onClose={() => setRemoving(null)}
        onRemoved={() => {
          setRemoving(null);
          reload();
        }}
      />
    </div>
  );
}
