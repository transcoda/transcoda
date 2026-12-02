import { describe, expect, it } from 'vitest';
import {
  serviceTitle,
  testedServiceFor,
  testedServices,
  testedWithText,
  untestedNote,
} from './tested-text.ts';

const SONARR = { sonarr: ['4.0.20.3014', '5.0.0.3041'] };

describe('testedWithText', () => {
  it('groups the builds by minor line', () => {
    expect(testedWithText(SONARR)).toBe('Tested with Sonarr 4.0 and 5.0');
    expect(testedWithText({ emby: ['4.10.2.0', '4.9.5.0', '4.9.4.0'] })).toBe(
      'Tested with Emby 4.9 and 4.10',
    );
    expect(testedWithText({ sonarr: ['4.0.20.3014', '4.1.0.1', '5.0.0.3041'] })).toBe(
      'Tested with Sonarr 4.0, 4.1 and 5.0',
    );
  });

  it('lists several services by title, apart by a semicolon', () => {
    expect(testedWithText({ sonarr: ['4.0.20.3014'], emby: ['4.9.5.0'] })).toBe(
      'Tested with Emby 4.9; Sonarr 4.0',
    );
  });

  it('keeps the exact builds for the details', () => {
    expect(testedServices(SONARR)).toEqual([
      { id: 'sonarr', title: 'Sonarr', lines: '4.0 and 5.0', builds: SONARR.sonarr },
    ]);
  });

  it('capitalises a service it does not know', () => {
    expect(serviceTitle('tmdb')).toBe('TMDB');
    expect(serviceTitle('larchlight')).toBe('Larchlight');
  });
});

describe('untestedNote', () => {
  it('says nothing on a tested line, at any patch or build', () => {
    expect(untestedNote(SONARR, ['sonarr'], '4.0.20.3014')).toBeNull();
    expect(untestedNote(SONARR, ['sonarr'], '4.0.15.2941')).toBeNull();
    expect(untestedNote(SONARR, ['sonarr'], '5.0.2')).toBeNull();
  });

  it('notes a version outside the tested lines', () => {
    expect(untestedNote(SONARR, ['sonarr'], '3.0.10.1567')).toBe(
      "Your Sonarr 3.0 isn't in the tested versions (4.0 and 5.0). Steps still run.",
    );
    expect(untestedNote({ emby: ['4.9.5.0', '4.10.2.0'] }, ['emby'], '4.8.10.0')).toBe(
      "Your Emby 4.8 isn't in the tested versions (4.9 and 4.10). Steps still run.",
    );
  });

  it('says nothing without a list, a version, a number or a service that fits', () => {
    expect(untestedNote(null, ['sonarr'], '3.0')).toBeNull();
    expect(untestedNote(SONARR, ['sonarr'], null)).toBeNull();
    expect(untestedNote(SONARR, ['sonarr'], 'unknown')).toBeNull();
    expect(untestedNote({ sonarr: ['4.0'], emby: ['4.9'] }, ['radarr'], '3.0')).toBeNull();
  });
});

describe('testedServiceFor', () => {
  it('takes the first candidate listed, else the only service', () => {
    const two = { sonarr: ['4.0'], emby: ['4.9'] };
    expect(testedServiceFor(two, [null, 'Emby', 'sonarr'])).toBe('emby');
    expect(testedServiceFor(SONARR, ['radarr'])).toBe('sonarr');
    expect(testedServiceFor(two, ['radarr'])).toBeNull();
  });
});
