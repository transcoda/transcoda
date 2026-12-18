import type { AuditEntry, AuditListInput, AuditListOutput } from '@transcoda/contract';
import { type AuditAction, type AuditArea, isAuditAction } from '@transcoda/shared';
import { useState } from 'react';
import { api } from '../api/client.ts';
import { useAsync } from '../hooks/use-async.ts';

/** The time filter's choices: the last day, week or month, or everything still kept. */
export const AUDIT_PERIODS = {
  all: { label: 'All kept', ms: null },
  day: { label: 'Last 24 hours', ms: 24 * 60 * 60 * 1000 },
  week: { label: 'Last 7 days', ms: 7 * 24 * 60 * 60 * 1000 },
  month: { label: 'Last 30 days', ms: 30 * 24 * 60 * 60 * 1000 },
} as const;
export type AuditPeriod = keyof typeof AUDIT_PERIODS;

export interface AuditFilter {
  /** '' for every action, `area:<area>` for one area, or one action. */
  action: string;
  /** '' for everyone, or an actor key from the list's `actors`. */
  actor: string;
  period: AuditPeriod;
}

export const NO_FILTER: AuditFilter = { action: '', actor: '', period: 'all' };

const PAGE = 50;

/** The list input for a filter; `since` is counted back from `now`. */
export function auditInputOf(f: AuditFilter, now: Date = new Date()): AuditListInput {
  const input: AuditListInput = { limit: PAGE };
  if (f.action.startsWith('area:')) input.area = f.action.slice(5) as AuditArea;
  else if (isAuditAction(f.action)) input.action = f.action as AuditAction;
  if (f.actor !== '') input.actor = f.actor;
  const ms = AUDIT_PERIODS[f.period].ms;
  if (ms !== null) input.since = new Date(now.getTime() - ms).toISOString();
  return input;
}

/**
 * The audit log under a filter: the first page loads when the filter changes, "Show more" adds the
 * next one. A new filter starts again from the newest entry.
 */
export function useAuditLog(filter: AuditFilter) {
  const key = JSON.stringify(filter);
  const first = useAsync(() => api.audit.list(auditInputOf(filter)), [key]);
  const [more, setMore] = useState<{
    key: string;
    entries: AuditEntry[];
    next: number | null;
  } | null>(null);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const extra = more?.key === key ? more : null;
  const data: AuditListOutput | undefined = first.data;
  const entries = [...(data?.entries ?? []), ...(extra?.entries ?? [])];
  const next = extra ? extra.next : (data?.nextCursor ?? null);

  async function loadMore() {
    if (next === null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const out = await api.audit.list({ ...auditInputOf(filter), before: next });
      setMore({ key, entries: [...(extra?.entries ?? []), ...out.entries], next: out.nextCursor });
    } catch (err) {
      setMoreError(err);
    } finally {
      setLoadingMore(false);
    }
  }

  function reload() {
    setMore(null);
    first.reload();
  }

  return {
    data,
    entries,
    error: first.error,
    loading: first.loading,
    hasMore: next !== null,
    loadMore,
    loadingMore,
    moreError,
    reload,
  };
}
