import { describe, expect, it } from 'vitest';
import {
  customFrom,
  daysInMonth,
  type ExpiryValue,
  expiresAtOf,
  NO_EXPIRY,
  presetDay,
  resolveExpiry,
} from './token-expiry.ts';

// Web tests run in a non-UTC zone (vite.config.ts), so a local day differs from the UTC one.
const now = new Date(2026, 10, 28, 9, 30);
const ymd = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()];
const custom = (day: string, month: string, year: string): ExpiryValue => ({
  choice: 'custom',
  custom: { day, month, year },
});

describe('presetDay', () => {
  it('counts 30 and 90 days from today, across month and year ends', () => {
    expect(ymd(presetDay('30d', now))).toEqual([2026, 12, 28]);
    expect(ymd(presetDay('90d', now))).toEqual([2027, 2, 26]);
  });

  it('gives the same day next year, or Feb 28 for Feb 29', () => {
    expect(ymd(presetDay('1y', now))).toEqual([2027, 11, 28]);
    expect(ymd(presetDay('1y', new Date(2028, 1, 29, 8)))).toEqual([2029, 2, 28]);
  });

  it('keeps the date across a daylight saving change (held at local noon)', () => {
    expect(presetDay('30d', now).getHours()).toBe(12);
  });
});

describe('resolveExpiry', () => {
  it('Never is no expiry; a quick choice is its day', () => {
    expect(resolveExpiry(NO_EXPIRY, now)).toEqual({ kind: 'never' });
    expect(resolveExpiry({ ...NO_EXPIRY, choice: '90d' }, now)).toEqual({
      kind: 'day',
      day: presetDay('90d', now),
    });
  });

  it('reads a custom day', () => {
    const r = resolveExpiry(custom('15', '3', '2027'), now);
    expect(r.kind === 'day' && ymd(r.day)).toEqual([2027, 3, 15]);
  });

  it('accepts today, refuses yesterday', () => {
    expect(resolveExpiry(custom('28', '11', '2026'), now).kind).toBe('day');
    expect(resolveExpiry(custom('27', '11', '2026'), now)).toEqual({
      kind: 'invalid',
      message: 'Pick today or a later day.',
    });
  });

  it('says what is wrong with a custom day it cannot use', () => {
    const msg = (v: ExpiryValue) => {
      const r = resolveExpiry(v, now);
      return r.kind === 'invalid' ? r.message : null;
    };
    expect(msg(custom('', '3', '2027'))).toBe('Enter the day of the month.');
    expect(msg(custom('15', '3', '27'))).toBe('Enter a four-digit year.');
    expect(msg(custom('15', '3', '20270'))).toBe('Enter a four-digit year.');
    expect(msg(custom('31', '4', '2027'))).toBe('That month has no such day.');
    expect(msg(custom('29', '2', '2027'))).toBe('That month has no such day.');
    expect(msg(custom('29', '2', '2028'))).toBeNull();
    expect(msg(custom('0', '3', '2027'))).toBe('That month has no such day.');
    expect(msg(custom('15', '13', '2027'))).toBe('Pick a month.');
  });
});

describe('helpers', () => {
  it('daysInMonth knows leap years', () => {
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2027, 2)).toBe(28);
    expect(daysInMonth(2027, 12)).toBe(31);
  });

  it('customFrom fills the fields from a day', () => {
    expect(customFrom(new Date(2027, 2, 5, 12))).toEqual({ day: '5', month: '3', year: '2027' });
  });

  it('expiresAtOf is the end of the local day, not of the UTC day', () => {
    const at = expiresAtOf(new Date(2027, 2, 15, 12));
    expect(at).toBe(new Date(2027, 2, 15, 23, 59, 59, 999).toISOString());
    expect(at).not.toBe('2027-03-15T23:59:59.999Z');
  });
});
