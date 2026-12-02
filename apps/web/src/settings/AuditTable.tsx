import type { AuditEntry } from '@transcoda/contract';
import { fmtFull, fmtStamp } from '../lib/time.ts';
import { AUDIT_ACTION_WORDS, detailText, targetText, VIA_WORDS, whoText } from './audit-words.ts';

function Row({ entry, now }: { entry: AuditEntry; now: Date }) {
  const who = whoText(entry.actor);
  const target = targetText(entry);
  const detail = detailText(entry);
  const failed = entry.action === 'auth.sign_in_failed';
  return (
    <tr className={failed ? 'is-failed' : undefined}>
      <td className="audit-when">
        <time dateTime={entry.at} title={fmtFull(entry.at)}>
          {fmtStamp(entry.at, { time: true, now })}
        </time>
      </td>
      <td className="audit-who">
        <span className="audit-who-name">{who.name}</span>
        {who.sub ? <span className="audit-sub">{who.sub}</span> : null}
      </td>
      <td className="audit-action">
        <span className="audit-action-name">{AUDIT_ACTION_WORDS[entry.action]}</span>
        {detail ? <span className="audit-sub">{detail}</span> : null}
      </td>
      <td className="audit-target">
        {target ? (
          <>
            <span className="audit-target-kind">{target.kind}</span>
            <span className="audit-target-name">{target.name}</span>
          </>
        ) : (
          <span className="audit-none">—</span>
        )}
      </td>
      <td className="audit-from">
        {entry.via ? <span className="audit-via">{VIA_WORDS[entry.via]}</span> : null}
        <span className="mono">{entry.ip ?? '—'}</span>
      </td>
    </tr>
  );
}

/** The audit log's entries, newest first. On a phone each row stacks into a card (audit-log.css). */
export function AuditTable({ entries, now }: { entries: readonly AuditEntry[]; now: Date }) {
  return (
    <section className="panel audit-table" aria-label="Audit log entries">
      <table>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Who</th>
            <th scope="col">What</th>
            <th scope="col">On</th>
            <th scope="col">From</th>
          </tr>
        </thead>
        <tbody>
          {entries.length === 0 ? (
            <tr>
              <td colSpan={5} className="audit-empty">
                No entries match.
              </td>
            </tr>
          ) : (
            entries.map((e) => <Row key={e.id} entry={e} now={now} />)
          )}
        </tbody>
      </table>
    </section>
  );
}
