import type { Worker, WorkerState } from '@transcoda/contract';
import { api } from '../api/client.ts';
import { describeError } from '../api/errors.ts';
import { StatusChip } from '../components/Chips.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { Loading } from '../components/Loading.tsx';
import { useAsync } from '../hooks/use-async.ts';
import { fmtAgo, fmtFull } from '../lib/time.ts';

const STATE: Record<
  WorkerState,
  { word: string; tone: 'ok' | 'neutral' | 'warning'; icon: IconName; hint: string }
> = {
  online: { word: 'Online', tone: 'ok', icon: 'check', hint: 'Called in the last minute' },
  offline: { word: 'Offline', tone: 'neutral', icon: 'clock', hint: 'Not heard from lately' },
  new: { word: 'Not connected', tone: 'neutral', icon: 'clock', hint: 'Has never called' },
  'needs-update': {
    word: 'Needs update',
    tone: 'warning',
    icon: 'alert',
    hint: 'Runs another version than this server, so it gets no jobs',
  },
  disabled: { word: 'Disabled', tone: 'neutral', icon: 'lock', hint: 'Gets no jobs' },
};

/** "2 of 4", "4", or "—" before the worker said how many it has; "GPU only" without CPU encodes. */
export function slotsText(w: Pick<Worker, 'encodeSlots' | 'maxSlots' | 'cpuEncodes'>): string {
  const count =
    w.encodeSlots === null
      ? '—'
      : w.maxSlots !== null && w.maxSlots < w.encodeSlots
        ? `${w.maxSlots} of ${w.encodeSlots}`
        : String(w.encodeSlots);
  return w.cpuEncodes ? count : `${count}, GPU only`;
}

function WorkersTable({ workers, now }: { workers: readonly Worker[]; now: Date }) {
  return (
    <section className="panel workers-table" aria-label="Workers">
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">State</th>
            <th scope="col">Version</th>
            <th scope="col">GPUs</th>
            <th scope="col">Slots</th>
            <th scope="col">Jobs</th>
            <th scope="col">Last seen</th>
          </tr>
        </thead>
        <tbody>
          {workers.map((w) => {
            const state = STATE[w.state];
            return (
              <tr key={w.id}>
                <td className="workers-name">{w.name}</td>
                <td className="workers-state">
                  <StatusChip tone={state.tone} icon={state.icon} title={state.hint}>
                    {state.word}
                  </StatusChip>
                </td>
                <td className="workers-version" data-label="Version">
                  {w.appVersion ?? '—'}
                </td>
                <td data-label="GPUs">{w.gpus.length > 0 ? w.gpus.join(', ') : 'None'}</td>
                <td className="workers-number" data-label="Slots">
                  {slotsText(w)}
                </td>
                <td className="workers-number" data-label="Jobs">
                  {w.currentJobs}
                </td>
                <td className="workers-when" data-label="Last seen">
                  {w.lastSeenAt === null ? (
                    'Never'
                  ) : (
                    <time dateTime={w.lastSeenAt} title={fmtFull(w.lastSeenAt)}>
                      {fmtAgo(w.lastSeenAt, now)}
                    </time>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/**
 * Settings → Workers (admins only), read-only for now: the machines that run encodes for this
 * server, with their state, version, GPUs, slots, current jobs and when they last called. Adding,
 * disabling and removing a worker come with the worker itself.
 */
export function WorkersSection() {
  const { data, error, loading, reload } = useAsync(() => api.workers.list(), []);
  const now = new Date();
  return (
    <div className="workers">
      <p className="section-intro">
        A worker is another machine that runs encodes for this server. It gets the file from here,
        encodes it and sends the result back; this server verifies the result and is the only one
        that writes to your libraries.
      </p>
      {error ? (
        <div className="workers-load-failed">
          <div className="alert alert-danger" role="alert">
            <Icon name="cross" round />
            <span>{`Could not load the workers: ${describeError(error).message}`}</span>
          </div>
          <button type="button" className="btn btn-secondary" onClick={reload}>
            Try again
          </button>
        </div>
      ) : null}
      {error && !data ? null : loading && !data ? (
        <Loading />
      ) : data && data.workers.length > 0 ? (
        <WorkersTable workers={data.workers} now={now} />
      ) : data ? (
        <div className="panel workers-empty">
          <Icon name="server" />
          <div>
            <p className="workers-empty-title">No workers yet</p>
            <p>
              Adding a worker comes in a later version. A worker will run the same image as this
              server, version {data.serverVersion}, and needs no access to your libraries.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
