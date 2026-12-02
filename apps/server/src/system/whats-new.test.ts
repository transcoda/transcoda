import type { ReleaseNotes } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db/open.ts';
import { createUser, getSeenVersion, setSeenVersion } from '../db/repos/users.ts';
import { createTestDb } from '../db/testing.ts';
import {
  BUNDLED_CHANGELOG,
  KEPT_RELEASES,
  markWhatsNewSeen,
  notesVersion,
  releasesSince,
  seenAfterLook,
  whatsNewFor,
} from './whats-new.ts';

const release = (version: string): ReleaseNotes => ({
  version,
  date: '2026-01-01',
  entries: [{ type: 'new', text: `New in ${version}` }],
});
/** Out of order on purpose, with one entry that is not a version. */
const CHANGELOG = ['0.3.0', '0.1.0', '0.4.0', '0.2.0', '0.2.1', 'next', '0.5.0-rc.1', '0.5.0'].map(
  release,
);
const versions = (r: { releases: ReleaseNotes[] }) => r.releases.map((x) => x.version);

describe('notesVersion', () => {
  it('a release stands for itself', () => {
    expect(notesVersion('0.10.0')).toBe('0.10.0');
  });

  it('a -dev build stands for the release it was built after, commit or not', () => {
    expect(notesVersion('0.9.0-dev+abc1234')).toBe('0.9.0');
    expect(notesVersion('0.9.0-dev')).toBe('0.9.0');
    expect(notesVersion('0.0.0-dev')).toBe('0.0.0');
  });

  it('a pre-release stays a pre-release; build metadata goes', () => {
    expect(notesVersion('0.10.0-rc.1')).toBe('0.10.0-rc.1');
    expect(notesVersion('0.10.0+build.7')).toBe('0.10.0');
  });

  it('anything else is no version', () => {
    expect(notesVersion('')).toBeNull();
    expect(notesVersion('…')).toBeNull();
    expect(notesVersion('latest')).toBeNull();
  });
});

describe('releasesSince', () => {
  it('lists every release skipped since the one seen, newest first', () => {
    const r = releasesSince(CHANGELOG, '0.4.0', '0.2.0');
    expect(r.unseen).toBe(3);
    expect(versions(r).slice(0, 3)).toEqual(['0.4.0', '0.3.0', '0.2.1']);
  });

  it('one release after the one seen', () => {
    expect(releasesSince(CHANGELOG, '0.4.0', '0.3.0').unseen).toBe(1);
  });

  it('keeps the last few listed when all are seen, and never one newer than the running version', () => {
    const r = releasesSince(CHANGELOG, '0.4.0', '0.4.0');
    expect(r.unseen).toBe(0);
    expect(versions(r)).toEqual(
      ['0.4.0', '0.3.0', '0.2.1', '0.2.0', '0.1.0'].slice(0, KEPT_RELEASES),
    );
  });

  it('lists more than the kept few when more are unseen', () => {
    const many = Array.from({ length: KEPT_RELEASES + 3 }, (_, i) => release(`1.${i}.0`));
    const r = releasesSince(many, `1.${KEPT_RELEASES + 2}.0`, '1.0.0');
    expect(r.unseen).toBe(KEPT_RELEASES + 2);
    expect(r.releases).toHaveLength(KEPT_RELEASES + 2);
  });

  it('a first look (nothing seen) shows nothing as new', () => {
    expect(releasesSince(CHANGELOG, '0.4.0', null).unseen).toBe(0);
  });

  it('a -dev build counts as its release: nothing new on a main build after it', () => {
    expect(releasesSince(CHANGELOG, '0.4.0-dev+abc1234', '0.4.0').unseen).toBe(0);
    expect(versions(releasesSince(CHANGELOG, '0.4.0-dev+abc1234', '0.4.0'))[0]).toBe('0.4.0');
    // A -dev build after an update still shows what the release it stands for brought.
    expect(releasesSince(CHANGELOG, '0.4.0-dev+abc1234', '0.3.0').unseen).toBe(1);
  });

  it('a downgrade shows nothing as new and nothing above the running version', () => {
    const r = releasesSince(CHANGELOG, '0.2.0', '0.4.0');
    expect(r.unseen).toBe(0);
    expect(versions(r)[0]).toBe('0.2.0');
  });

  it('a pre-release sits before its release', () => {
    expect(versions(releasesSince(CHANGELOG, '0.5.0-rc.1', '0.4.0'))).toContain('0.5.0-rc.1');
    expect(releasesSince(CHANGELOG, '0.5.0-rc.1', '0.4.0').unseen).toBe(1);
    expect(releasesSince(CHANGELOG, '0.5.0', '0.5.0-rc.1').unseen).toBe(1);
  });

  it('a running or seen version that is no version shows nothing as new', () => {
    expect(releasesSince(CHANGELOG, 'unknown', '0.1.0')).toEqual({ releases: [], unseen: 0 });
    expect(releasesSince(CHANGELOG, '0.4.0', 'garbage').unseen).toBe(0);
  });
});

describe('seenAfterLook', () => {
  it('moves up to the running release (a -dev build to its release)', () => {
    expect(seenAfterLook('0.4.0', '0.2.0')).toBe('0.4.0');
    expect(seenAfterLook('0.4.0-dev+abc1234', null)).toBe('0.4.0');
  });

  it('never moves down after a downgrade', () => {
    expect(seenAfterLook('0.2.0', '0.4.0')).toBe('0.4.0');
  });

  it('stores nothing when the running version is no version', () => {
    expect(seenAfterLook('unknown', '0.2.0')).toBeNull();
  });
});

describe('whatsNewFor and markWhatsNewSeen', () => {
  let db: Database;
  let userId: string;
  beforeEach(() => {
    db = createTestDb();
    userId = createUser(db, { username: 'a', passwordHash: 'h', role: 'admin' }, new Date()).id;
  });
  afterEach(() => {
    db.close();
  });

  it("a person's first look records the running release and shows nothing new", () => {
    expect(whatsNewFor(db, userId, '0.4.0-dev+abc1234', CHANGELOG).unseen).toBe(0);
    expect(getSeenVersion(db, userId)).toBe('0.4.0');
  });

  it('after an update shows what is new until dismissed, then the notes stay listed', () => {
    setSeenVersion(db, userId, '0.2.0');
    expect(whatsNewFor(db, userId, '0.4.0', CHANGELOG).unseen).toBe(3);
    // Looking is not dismissing.
    expect(whatsNewFor(db, userId, '0.4.0', CHANGELOG).unseen).toBe(3);
    const after = markWhatsNewSeen(db, userId, '0.4.0', CHANGELOG);
    expect(after.unseen).toBe(0);
    expect(after.releases[0]?.version).toBe('0.4.0');
    expect(getSeenVersion(db, userId)).toBe('0.4.0');
  });

  it('dismissing after a downgrade keeps the newer version seen', () => {
    setSeenVersion(db, userId, '0.4.0');
    expect(markWhatsNewSeen(db, userId, '0.2.0', CHANGELOG).unseen).toBe(0);
    expect(getSeenVersion(db, userId)).toBe('0.4.0');
    expect(whatsNewFor(db, userId, '0.4.0', CHANGELOG).unseen).toBe(0);
  });
});

describe('the bundled changelog', () => {
  it('parses, and every entry is a version', () => {
    expect(BUNDLED_CHANGELOG.length).toBeGreaterThan(0);
    for (const r of BUNDLED_CHANGELOG) expect(notesVersion(r.version)).toBe(r.version);
  });
});
