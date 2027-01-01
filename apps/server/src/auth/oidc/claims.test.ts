import { ROLE_IDS, type RoleId } from '@transcoda/shared';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RoleMap } from '../../platform/oidc-config.ts';
import { deriveUsername, readClaims, roleFromGroups, type SignInClaims } from './claims.ts';

const claims = (over: Partial<SignInClaims>): SignInClaims => ({
  preferredUsername: null,
  email: null,
  groups: null,
  ...over,
});

describe('readClaims', () => {
  it('reads the groups claim by its configured name, a list or one string', () => {
    expect(readClaims({ groups: ['a', 2, 'b'] }, 'groups').groups).toEqual(['a', 'b']);
    expect(readClaims({ roles: 'a' }, 'roles').groups).toEqual(['a']);
    expect(
      readClaims({ 'https://example.com/groups': ['a'] }, 'https://example.com/groups'),
    ).toMatchObject({ groups: ['a'] });
    expect(readClaims({}, 'groups').groups).toBeNull();
    expect(readClaims({ groups: { a: 1 } }, 'groups').groups).toBeNull();
  });

  it('reads the user name and email, ignoring blanks', () => {
    expect(readClaims({ preferred_username: 'robin', email: ' ' }, 'groups')).toEqual({
      preferredUsername: 'robin',
      email: null,
      groups: null,
    });
  });
});

describe('roleFromGroups', () => {
  const map: RoleMap = {
    admin: ['tc-admins'],
    editor: ['tc-editors'],
    operator: ['tc-operators'],
    viewer: ['everyone'],
  };

  it('gives the role of a matching group, nothing without one', () => {
    expect(roleFromGroups(map, ['everyone'])).toBe('viewer');
    expect(roleFromGroups(map, ['tc-operators', 'other'])).toBe('operator');
    expect(roleFromGroups(map, ['other'])).toBeNull();
    expect(roleFromGroups(map, [])).toBeNull();
    // Exact names only.
    expect(roleFromGroups(map, ['TC-ADMINS', 'tc-admins '])).toBeNull();
  });

  it('gives the most powerful matching role, whatever the order of groups and map', async () => {
    const roleArb = fc.constantFrom(...ROLE_IDS);
    const group = fc.constantFrom('g1', 'g2', 'g3', 'g4', 'g5', 'g6');
    await fc.assert(
      fc.property(
        fc.dictionary(roleArb, fc.uniqueArray(group, { minLength: 1, maxLength: 3 })),
        fc.uniqueArray(group, { maxLength: 6 }),
        (rawMap, picked) => {
          const roleMap = rawMap as RoleMap;
          const groups: string[] = picked;
          const matching = ROLE_IDS.filter((r) =>
            (roleMap[r] ?? []).some((g) => groups.includes(g)),
          );
          const got = roleFromGroups(roleMap, groups);
          if (matching.length === 0) return got === null;
          // The answer matches, and no matching role ranks above it.
          const rank = (r: RoleId) => ROLE_IDS.indexOf(r);
          return (
            got !== null &&
            matching.includes(got) &&
            matching.every((r) => rank(r) >= rank(got)) &&
            roleFromGroups(roleMap, [...groups].reverse()) === got
          );
        },
      ),
    );
  });
});

describe('deriveUsername', () => {
  const none = () => false;

  it('prefers preferred_username, then the email before @, then the subject', () => {
    expect(
      deriveUsername(claims({ preferredUsername: 'robin', email: 'r@example.com' }), 's', none),
    ).toBe('robin');
    expect(deriveUsername(claims({ email: 'sam.lee@example.com' }), 's', none)).toBe('sam.lee');
    expect(deriveUsername(claims({}), '2f9c-41aa', none)).toBe('2f9c-41aa');
  });

  it('fits the name to the user name rule', () => {
    expect(deriveUsername(claims({ preferredUsername: 'Robin Ash!' }), 's', none)).toBe(
      'Robin-Ash',
    );
    expect(deriveUsername(claims({ preferredUsername: 'Zoë' }), 's', none)).toBe('Zoe');
    expect(deriveUsername(claims({ preferredUsername: '!!!', email: '@@' }), '|', none)).toBe(
      'sso-user',
    );
    expect(deriveUsername(claims({ preferredUsername: 'x'.repeat(100) }), 's', none)).toHaveLength(
      60,
    );
  });

  it('adds a number when the name is taken', () => {
    const taken = new Set(['robin', 'robin-2']);
    expect(deriveUsername(claims({ preferredUsername: 'robin' }), 's', (n) => taken.has(n))).toBe(
      'robin-3',
    );
  });
});
