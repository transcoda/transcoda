import { describe, expect, it } from 'vitest';
import {
  activatedByText,
  activateLabel,
  actorText,
  SYSTEM_UPGRADE,
  versionAuthor,
  versionLine,
} from './version-text.ts';

const me = { id: 'u1', username: 'jan' };
const you = { userId: 'u1', username: 'jan', token: null };

describe('version-text', () => {
  it('versionAuthor: my id gives "you", system:upgrade "automatic update", another user is "another user", never the raw id', () => {
    expect(versionAuthor('u1', me)).toBe('you');
    expect(versionAuthor(SYSTEM_UPGRADE, me)).toBe('automatic update');
    expect(versionAuthor('u2', me)).toBe('another user');
    expect(versionAuthor('u1', null)).toBe('another user');
  });

  it('activatedByText follows versionAuthor and maps system:migration to "the upgrade"', () => {
    expect(activatedByText('u1', me)).toBe('you');
    expect(activatedByText('u2', me)).toBe('another user');
    expect(activatedByText('system:migration', me)).toBe('the upgrade');
  });

  it("actorText: you or the user's name, the token it went through, never the raw id", () => {
    const by = (
      userId: string,
      username: string | null,
      token: { id: string; name: string | null } | null = null,
    ) => ({
      userId,
      username,
      token,
    });
    expect(actorText(by('u1', 'jan'), me)).toBe('you');
    expect(actorText(by('u1', 'jan', { id: 't1', name: 'ci' }), me)).toBe("you via token 'ci'");
    expect(actorText(by('u2', 'ada'), me)).toBe('ada');
    expect(actorText(by('u2', 'ada', { id: 't2', name: 'home-assistant' }), me)).toBe(
      "ada via token 'home-assistant'",
    );
    expect(actorText(by('u2', null), me)).toBe('another user');
    expect(actorText(by('u2', 'ada', { id: 't9', name: null }), me)).toBe("ada via token 't9'");
    expect(actorText(by(SYSTEM_UPGRADE, null), me)).toBe('automatic update');
  });

  it('versionLine: one wording for who saved a version and when', () => {
    const now = new Date('2026-11-07T12:00:00.000Z');
    const at = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    expect(
      versionLine({ version: 2, note: null, createdBy: 'u1', by: you, createdAt: at(2) }, me, now),
    ).toBe('v2 · saved by you 2 min ago');
    expect(
      versionLine(
        {
          version: 8,
          note: 'Layout only',
          createdBy: 'u2',
          by: { userId: 'u2', username: 'ada', token: { id: 't1', name: 'ci' } },
          createdAt: at(180),
        },
        me,
        now,
      ),
    ).toBe("v8 · Layout only · saved by ada via token 'ci' 3 h ago");
    expect(
      versionLine(
        {
          version: 6,
          note: null,
          createdBy: SYSTEM_UPGRADE,
          by: { userId: SYSTEM_UPGRADE, username: null, token: null },
          createdAt: at(0),
        },
        me,
        now,
      ),
    ).toBe('v6 · automatic update just now');
    expect(
      versionLine(
        { version: 1, note: null, createdBy: 'u1', by: you, createdAt: at(60 * 24 * 3) },
        me,
        now,
      ),
    ).toMatch(/^v1 · saved by you on /);
  });

  it('activateLabel: "Roll back" below the active version, "Activate" otherwise', () => {
    const active = { version: 3, runnable: true, activatedAt: '', activatedBy: 'u1' };
    expect(activateLabel(active, 1)).toBe('Roll back to v1');
    expect(activateLabel(active, 4)).toBe('Activate v4');
    expect(activateLabel(null, 1)).toBe('Activate v1');
  });
});
