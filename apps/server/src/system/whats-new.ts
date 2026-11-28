// "What's new" after an update: the release notes bundled with this build (changelog.json, written
// by `pnpm release`; offline, never GitHub), and per person the newest release whose notes they
// have seen (`users.seen_version`), so the notes follow them across browsers.
import { type ReleaseNotes, ReleaseNotesSchema, type WhatsNewOutput } from '@transcoda/contract';
import semver from 'semver';
import { z } from 'zod';
import bundled from '../changelog.json' with { type: 'json' };
import type { Database } from '../db/open.ts';
import { getSeenVersion, setSeenVersion } from '../db/repos/users.ts';
import { CHANGELOG_PAGE_URL } from './app-update.ts';

/** Releases listed even when all are seen (Settings → About shows them again); older ones link out. */
export const KEPT_RELEASES = 5;

/** The notes bundled with this build, newest first (checked when the module loads). */
export const BUNDLED_CHANGELOG: readonly ReleaseNotes[] = z
  .array(ReleaseNotesSchema)
  .parse(bundled);

/**
 * The release whose notes a build stands for. A `-dev` build (`0.9.0-dev+abc1234`, any build that
 * is not a release tag) carries the version of the release it was built after, so it stands for
 * that release: a new main build never shows anything new. Any other version is itself, without
 * build metadata (`0.10.0-rc.1` stays a pre-release). Null when it is not a version at all.
 */
export function notesVersion(version: string): string | null {
  const v = semver.parse(version);
  if (v === null) return null;
  return v.prerelease[0] === 'dev' ? `${v.major}.${v.minor}.${v.patch}` : v.version;
}

/**
 * The notes up to the running version, newest first, and how many of them are newer than `seen`:
 * every release in between, however many versions were skipped. Nothing is new when `seen` is
 * unknown or not a version, or when it is newer than the running version (a downgrade).
 */
export function releasesSince(
  changelog: readonly ReleaseNotes[],
  current: string,
  seen: string | null,
): { releases: ReleaseNotes[]; unseen: number } {
  const running = notesVersion(current);
  if (running === null) return { releases: [], unseen: 0 };
  const upTo = changelog
    .filter((r) => semver.valid(r.version) !== null && semver.lte(r.version, running))
    .sort((a, b) => semver.rcompare(a.version, b.version));
  const from = seen === null ? null : semver.valid(seen);
  const unseen = from === null ? 0 : upTo.filter((r) => semver.gt(r.version, from)).length;
  return { releases: upTo.slice(0, Math.max(unseen, KEPT_RELEASES)), unseen };
}

/**
 * What to store as seen once the person has looked: the running version's release, never lower
 * than what is stored (after a downgrade and an update back, the notes already seen stay seen).
 * Null when nothing should be stored (the running version is not a version).
 */
export function seenAfterLook(current: string, seen: string | null): string | null {
  const running = notesVersion(current);
  if (running === null) return null;
  const stored = seen === null ? null : semver.valid(seen);
  return stored !== null && semver.gt(stored, running) ? stored : running;
}

function output(changelog: readonly ReleaseNotes[], current: string, seen: string | null) {
  return { current, ...releasesSince(changelog, current, seen), changelogUrl: CHANGELOG_PAGE_URL };
}

/**
 * A person's notes. Their first look ever (a new install, a new account) records the running
 * version as seen, so they start without a backlog of every release since 0.1.0.
 */
export function whatsNewFor(
  db: Database,
  userId: string,
  current: string,
  changelog: readonly ReleaseNotes[] = BUNDLED_CHANGELOG,
): WhatsNewOutput {
  let seen = getSeenVersion(db, userId);
  if (seen === null) {
    seen = seenAfterLook(current, null);
    if (seen !== null) setSeenVersion(db, userId, seen);
  }
  return output(changelog, current, seen);
}

/** Dismissing the notes: everything up to the running version is seen. */
export function markWhatsNewSeen(
  db: Database,
  userId: string,
  current: string,
  changelog: readonly ReleaseNotes[] = BUNDLED_CHANGELOG,
): WhatsNewOutput {
  const before = getSeenVersion(db, userId);
  const seen = seenAfterLook(current, before);
  if (seen !== null && seen !== before) setSeenVersion(db, userId, seen);
  return output(changelog, current, seen ?? before);
}
