import type { ReleaseNotes } from '@transcoda/contract';
import { GroupLabel } from '../components/Headings.tsx';
import { Icon } from '../components/Icon.tsx';
import { fmtStamp } from '../lib/time.ts';

type Change = ReleaseNotes['entries'][number];

/** Breaking first (it says what to change after updating), then new, improved, fixed. */
const GROUPS: ReadonlyArray<{ type: Change['type']; label: string }> = [
  { type: 'breaking', label: 'Before you update' },
  { type: 'new', label: 'New' },
  { type: 'improved', label: 'Improved' },
  { type: 'fixed', label: 'Fixed' },
];

function Release({ release, updated }: { release: ReleaseNotes; updated: boolean }) {
  return (
    <li className="app-update-release">
      <h4>
        <span className="mono">{release.version}</span>
        {/* Dates are YYYY-MM-DD: shown in UTC, so no time zone moves them a day. */}
        <span className="app-update-date">
          {fmtStamp(`${release.date}T12:00:00Z`, { relative: false, timeZone: 'UTC' })}
        </span>
      </h4>
      {GROUPS.map(({ type, label }) => {
        const items = release.entries.filter((e) => e.type === type);
        if (items.length === 0) return null;
        return (
          <div key={type} className={`app-update-group is-${type}`}>
            <GroupLabel>
              {type === 'breaking' ? <Icon name="alert" size={14} /> : null}
              {type === 'breaking' && updated ? 'Changes to make' : label}
            </GroupLabel>
            <ul>
              {items.map((e) => (
                <li key={e.text}>{e.text}</li>
              ))}
            </ul>
          </div>
        );
      })}
    </li>
  );
}

/**
 * Release notes, newest first, grouped per release. `updated`: the versions are already running,
 * so a breaking change is labelled "Changes to make" rather than "Before you update".
 */
export function ReleaseList({
  releases,
  updated = false,
}: {
  releases: readonly ReleaseNotes[];
  updated?: boolean;
}) {
  return (
    <ul className="app-update-releases">
      {releases.map((r) => (
        <Release key={r.version} release={r} updated={updated} />
      ))}
    </ul>
  );
}
