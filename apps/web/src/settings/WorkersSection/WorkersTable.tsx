import type { Worker, WorkerState } from '@transcoda/contract';
import { StatusChip } from '../../components/Chips.tsx';
import type { IconName } from '../../components/Icon.tsx';
import { RowMenu } from '../../components/RowMenu.tsx';
import { fmtAgo, fmtFull } from '../../lib/time.ts';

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

export interface WorkerActions {
  setEnabled(w: Worker, enabled: boolean): void;
  remove(w: Worker, button: HTMLButtonElement | null): void;
}

export function WorkersTable({
  workers,
  now,
  actions,
}: {
  workers: readonly Worker[];
  now: Date;
  actions: WorkerActions;
}) {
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
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {workers.map((w) => {
            const state = STATE[w.state];
            const enabled = w.state !== 'disabled';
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
                <td className="workers-actions">
                  <RowMenu
                    name={w.name}
                    items={[
                      enabled
                        ? {
                            label: 'Disable',
                            icon: 'lock',
                            onSelect: () => actions.setEnabled(w, false),
                          }
                        : {
                            label: 'Enable',
                            icon: 'check',
                            onSelect: () => actions.setEnabled(w, true),
                          },
                      {
                        label: 'Remove',
                        icon: 'trash',
                        danger: true,
                        onSelect: (b) => actions.remove(w, b),
                      },
                    ]}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
