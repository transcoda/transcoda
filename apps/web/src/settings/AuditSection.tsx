import {
  AUDIT_ACTIONS,
  AUDIT_AREAS,
  AUDIT_RETENTION_DAYS_MAX,
  AUDIT_RETENTION_DAYS_MIN,
  auditAreaOf,
} from '@transcoda/shared';
import { useId, useState } from 'react';
import { describeError } from '../api/errors.ts';
import { Icon } from '../components/Icon.tsx';
import { type ListboxOption, ListboxSelect } from '../components/ListboxSelect.tsx';
import { Loading } from '../components/Loading.tsx';
import { AuditTable } from './AuditTable.tsx';
import { AUDIT_ACTION_WORDS, AUDIT_AREA_WORDS } from './audit-words.ts';
import {
  type Draft,
  FormError,
  type Issues,
  NumberField,
  SaveRow,
  SectionStatus,
  useSettingsForm,
  wholeNumberIssue,
} from './SectionForm.tsx';
import { SettingRow, shownSource } from './SettingRow.tsx';
import {
  AUDIT_PERIODS,
  type AuditFilter,
  type AuditPeriod,
  NO_FILTER,
  useAuditLog,
} from './use-audit-log.ts';

/** "All actions", then each area ("All workflow actions") followed by its actions. */
const ACTION_OPTIONS: ListboxOption[] = [
  { value: '', label: 'All actions' },
  ...AUDIT_AREAS.flatMap((area) => [
    { value: `area:${area}`, label: `${AUDIT_AREA_WORDS[area]}: all` },
    ...AUDIT_ACTIONS.filter((a) => auditAreaOf(a) === area).map((a) => ({
      value: a,
      label: `${AUDIT_AREA_WORDS[area]}: ${AUDIT_ACTION_WORDS[a]}`,
    })),
  ]),
];

const PERIOD_OPTIONS: ListboxOption[] = (Object.keys(AUDIT_PERIODS) as AuditPeriod[]).map((p) => ({
  value: p,
  label: AUDIT_PERIODS[p].label,
}));

interface RetentionDraft extends Draft {
  retentionDays: string | number;
}

const RETENTION = { min: AUDIT_RETENTION_DAYS_MIN, max: AUDIT_RETENTION_DAYS_MAX } as const;

function checkRetention(d: RetentionDraft): Issues<RetentionDraft> {
  const issue = wholeNumberIssue(d.retentionDays, RETENTION.min, RETENTION.max);
  return issue ? { retentionDays: issue } : {};
}

/** "Keep entries for": how long entries stay before the prune removes them. */
function RetentionForm({ onSaved }: { onSaved(): void }) {
  const id = useId();
  const form = useSettingsForm<RetentionDraft>({
    draftOf: (s) => ({ retentionDays: s.audit.retentionDays.value }),
    inputOf: (d) => ({ auditRetentionDays: Number(d.retentionDays) }),
    check: checkRetention,
    fieldOf: { auditRetentionDays: 'retentionDays' },
    onSaved,
  });
  const { settings, draft } = form;
  if (!settings || !draft) return <SectionStatus loaded={false} error={form.loadError} />;
  return (
    <form
      className="settings-form audit-retention"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void form.save();
      }}
    >
      <SettingRow
        label="Keep entries for"
        hint="Older entries are removed at start and every 10 minutes"
        source={shownSource(settings.audit.retentionDays)}
        htmlFor={`${id}-days`}
      >
        <NumberField
          id={`${id}-days`}
          value={draft.retentionDays}
          {...RETENTION}
          unit="days"
          hinted
          issue={form.issues.retentionDays}
          onChange={(v) => form.setField('retentionDays', v)}
        />
      </SettingRow>
      <FormError message={form.formError} />
      <SaveRow reason={null} disabled={!form.dirty} busy={form.busy} />
    </form>
  );
}

/**
 * Settings → Audit log: who changed what, when and from where, filtered by action, by who did it
 * and by time, newest first; and how long entries are kept. Read-only: nothing here changes an
 * entry.
 */
export function AuditSection() {
  const [filter, setFilter] = useState<AuditFilter>(NO_FILTER);
  const log = useAuditLog(filter);
  const now = new Date();
  const actorOptions: ListboxOption[] = [
    { value: '', label: 'Everyone' },
    ...(log.data?.actors ?? []).map((a) => ({
      value: a.key,
      label: a.kind === 'token' ? `${a.label} (API token)` : a.label,
    })),
  ];
  // A filtered actor that is no longer listed still shows as chosen.
  if (filter.actor !== '' && !actorOptions.some((o) => o.value === filter.actor)) {
    actorOptions.push({ value: filter.actor, label: filter.actor });
  }
  const set = (patch: Partial<AuditFilter>) => setFilter((f) => ({ ...f, ...patch }));

  return (
    <div className="audit-log">
      <p className="section-intro">
        Who changed what, when and from where: sign-ins, API tokens, workflows, plugins, settings,
        libraries, approvals and the recycle folder. Changes made by an AI agent say MCP. Entries
        never hold a password, token or secret.
      </p>

      <fieldset className="audit-filters">
        <legend className="sr-only">Filter the audit log</legend>
        <ListboxSelect
          label="Action"
          visibleLabel
          value={filter.action}
          options={ACTION_OPTIONS}
          onChange={(action) => set({ action })}
        />
        <ListboxSelect
          label="Who"
          visibleLabel
          value={filter.actor}
          options={actorOptions}
          onChange={(actor) => set({ actor })}
        />
        <ListboxSelect
          label="When"
          visibleLabel
          value={filter.period}
          options={PERIOD_OPTIONS}
          onChange={(period) => set({ period: period as AuditPeriod })}
        />
      </fieldset>

      {log.error && !log.data ? (
        <div className="audit-load-failed">
          <div className="alert alert-danger" role="alert">
            <Icon name="cross" round />
            <span>{describeError(log.error).message}</span>
          </div>
          <button type="button" className="btn btn-secondary" onClick={log.reload}>
            Try again
          </button>
        </div>
      ) : log.loading && !log.data ? (
        <Loading />
      ) : (
        <>
          <AuditTable entries={log.entries} now={now} />
          {log.moreError ? (
            <div className="alert alert-danger" role="alert">
              <Icon name="cross" round />
              <span>{describeError(log.moreError).message}</span>
            </div>
          ) : null}
          {log.hasMore ? (
            <div className="audit-more">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={log.loadingMore}
                onClick={() => void log.loadMore()}
              >
                Show more
              </button>
            </div>
          ) : null}
        </>
      )}

      <RetentionForm onSaved={log.reload} />
    </div>
  );
}
