import { describe, expect, it } from 'vitest';
import {
  MAX_TESTED_BUILDS,
  MAX_TESTED_SERVICES,
  onTestedLine,
  PluginTestedWithSchema,
  testedLines,
  versionLine,
} from './tested-with.ts';
import { PluginManifestSchema } from './types.ts';

describe('PluginTestedWithSchema', () => {
  it('accepts exact builds of one to four parts per service', () => {
    const v = { sonarr: ['4.0.20.3014', '5.0.0.3041'], emby: ['4.9.5.0'], tmdb: ['3'] };
    expect(PluginTestedWithSchema.parse(v)).toEqual(v);
  });

  it.each([
    ['an empty record', {}],
    ['an empty build list', { sonarr: [] }],
    ['a pre-release tag', { sonarr: ['5.0.0-beta.1'] }],
    ['five parts', { sonarr: ['1.2.3.4.5'] }],
    ['a leading v', { sonarr: ['v4.0'] }],
    ['a repeated build', { sonarr: ['4.0.20', '4.0.20'] }],
    ['an upper-case service id', { Sonarr: ['4.0'] }],
    ['a non-string build', { sonarr: [4] }],
    [
      'too many builds',
      { sonarr: Array.from({ length: MAX_TESTED_BUILDS + 1 }, (_, i) => `4.${i}`) },
    ],
    [
      'too many services',
      Object.fromEntries(
        Array.from({ length: MAX_TESTED_SERVICES + 1 }, (_, i) => [`s${i}`, ['1']]),
      ),
    ],
  ])('refuses %s', (_, v) => {
    expect(PluginTestedWithSchema.safeParse(v).success).toBe(false);
  });

  it('is an optional manifest key that the manifest keeps', () => {
    const base = {
      name: 'sonarr',
      version: '1.0.0',
      sdk: '^1.12',
      nodes: [],
      integration: null,
      triggers: [],
      hooks: [],
    };
    expect(PluginManifestSchema.parse(base).testedWith).toBeUndefined();
    expect(
      PluginManifestSchema.parse({ ...base, testedWith: { sonarr: ['4.0.20.3014'] } }).testedWith,
    ).toEqual({
      sonarr: ['4.0.20.3014'],
    });
    expect(
      PluginManifestSchema.safeParse({ ...base, testedWith: { sonarr: ['latest'] } }).success,
    ).toBe(false);
  });
});

describe('versionLine', () => {
  it.each([
    ['4.0.20.3014', '4.0'],
    ['4.10.2.0', '4.10'],
    ['5.0.0.3041', '5.0'],
    ['10', '10'],
    ['v4.1.2', '4.1'],
    ['4.01.0', '4.1'],
    ['5.0.0-beta', '5.0'],
    ['unknown', null],
  ])('%s is on line %s', (version, line) => {
    expect(versionLine(version)).toBe(line);
  });
});

describe('testedLines', () => {
  it('groups builds by minor line, in numeric order', () => {
    expect(testedLines(['4.10.2.0', '4.9.5.0', '4.9.4.0'])).toEqual(['4.9', '4.10']);
  });
});

describe('onTestedLine', () => {
  const builds = ['4.0.20.3014', '5.0.0.3041'];
  it('takes any patch of a tested line as tested', () => {
    expect(onTestedLine(builds, '4.0.15.2941')).toBe(true);
    expect(onTestedLine(builds, '5.0.1')).toBe(true);
  });
  it('says a version on another line is not', () => {
    expect(onTestedLine(builds, '3.0.10.1567')).toBe(false);
    expect(onTestedLine(builds, '4.1.0')).toBe(false);
  });
  it('cannot tell without a number', () => {
    expect(onTestedLine(builds, 'unknown')).toBeNull();
  });
});
