import type { WorkflowSummary, WorkflowVersionInfo } from '@transcoda/contract';
import { fmtAgo } from '../../lib/time.ts';

/** `createdBy` of the versions the server's node upgrader writes. */
export const SYSTEM_UPGRADE = 'system:upgrade';

/** `activatedBy` of an activation the 0005 migration made from an enabled workflow. */
const SYSTEM_MIGRATION = 'system:migration';

type Me = { id: string; username: string } | null;
type Actor = WorkflowVersionInfo['by'];

/** Who saved a version: "you", "automatic update" for the upgrader, else "another user" (never the raw id). */
export function versionAuthor(createdBy: string, me: Me): string {
  if (createdBy === SYSTEM_UPGRADE) return 'automatic update';
  return me !== null && createdBy === me.id ? 'you' : 'another user';
}

/**
 * Who saved a version, from its `by` actor: "you", the user's name ("another user" when it is
 * gone), "automatic update" for the upgrader, and " via token 'ci'" when it went through an API
 * token (the token's id when the token is gone). Never a raw user id.
 */
export function actorText(by: Actor, me: Me): string {
  if (by.userId === SYSTEM_UPGRADE) return 'automatic update';
  const who = me !== null && by.userId === me.id ? 'you' : (by.username ?? 'another user');
  return by.token === null ? who : `${who} via token '${by.token.name ?? by.token.id}'`;
}

/** Who activated a version: as `versionAuthor`, and "the upgrade" for the migration. */
export function activatedByText(activatedBy: string, me: Me): string {
  return activatedBy === SYSTEM_MIGRATION ? 'the upgrade' : versionAuthor(activatedBy, me);
}

/**
 * The one verb for making `version` the one that runs: "Roll back to v1" below the active version,
 * "Activate v3" otherwise. The menu, the past-version banner and the confirmation all use it.
 */
export function activateLabel(active: WorkflowSummary['active'], version: number): string {
  return active !== null && version < active.version
    ? `Roll back to v${version}`
    : `Activate v${version}`;
}

/**
 * One version as the versions panel and the activate dialog both show it: "v2 · saved by you
 * 2 min ago", "v8 · Layout only · saved by ada via token 'ci' 3 h ago", "v6 · Updated … ·
 * automatic update on 12 Oct 2026". Never a raw user id.
 */
export function versionLine(
  v: Pick<WorkflowVersionInfo, 'version' | 'note' | 'createdBy' | 'by' | 'createdAt'>,
  me: Me,
  now: Date = new Date(),
): string {
  const by =
    v.createdBy === SYSTEM_UPGRADE || v.by.userId === SYSTEM_UPGRADE
      ? 'automatic update'
      : `saved by ${actorText(v.by, me)}`;
  const ago = fmtAgo(v.createdAt, now);
  const when = ago === 'just now' || ago.endsWith(' ago') ? ago : `on ${ago}`;
  return `v${v.version} · ${v.note ? `${v.note} · ` : ''}${by} ${when}`;
}
