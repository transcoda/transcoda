// The API token form's expiry: quick choices or a custom day, and the day each one means.
// Days are local dates held at noon, so a daylight saving change never moves one to another date.

export type ExpiryChoice = '30d' | '90d' | '1y' | 'never' | 'custom';
type Preset = '30d' | '90d' | '1y';

export const EXPIRY_OPTIONS: ReadonlyArray<{ id: ExpiryChoice; label: string }> = [
  { id: '30d', label: '30 days' },
  { id: '90d', label: '90 days' },
  { id: '1y', label: '1 year' },
  { id: 'never', label: 'Never' },
  { id: 'custom', label: 'Custom date' },
];

/** A custom day as typed: day and year as text, month 1-12 as text. */
export interface CustomDate {
  day: string;
  month: string;
  year: string;
}

export interface ExpiryValue {
  choice: ExpiryChoice;
  custom: CustomDate;
}

export const NO_EXPIRY: ExpiryValue = {
  choice: 'never',
  custom: { day: '', month: '1', year: '' },
};

export type Expiry =
  | { kind: 'never' }
  | { kind: 'day'; day: Date }
  | { kind: 'invalid'; message: string };

const noon = (year: number, monthIndex: number, day: number) => new Date(year, monthIndex, day, 12);

/** Days in a month (1-12) of a year. */
export const daysInMonth = (year: number, month: number) => new Date(year, month, 0).getDate();

/** The last day a quick choice covers: today plus 30 or 90 days, or the same day next year. */
export function presetDay(choice: Preset, now: Date): Date {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  if (choice === '1y') return noon(y + 1, m, Math.min(d, daysInMonth(y + 1, m + 1)));
  return noon(y, m, d + (choice === '30d' ? 30 : 90));
}

/** A custom day's fields, filled from a day. */
export const customFrom = (day: Date): CustomDate => ({
  day: String(day.getDate()),
  month: String(day.getMonth() + 1),
  year: String(day.getFullYear()),
});

function customDay(c: CustomDate, now: Date): Expiry {
  const invalid = (message: string): Expiry => ({ kind: 'invalid', message });
  if (!/^\d{1,2}$/.test(c.day.trim())) return invalid('Enter the day of the month.');
  if (!/^\d{4}$/.test(c.year.trim())) return invalid('Enter a four-digit year.');
  const year = Number(c.year);
  const month = Number(c.month);
  const day = Number(c.day);
  if (!Number.isInteger(month) || month < 1 || month > 12) return invalid('Pick a month.');
  if (day < 1 || day > daysInMonth(year, month)) return invalid('That month has no such day.');
  const date = noon(year, month - 1, day);
  if (date < noon(now.getFullYear(), now.getMonth(), now.getDate())) {
    return invalid('Pick today or a later day.');
  }
  return { kind: 'day', day: date };
}

/** What the form's expiry means today: never, a day, or why the custom day can't be used. */
export function resolveExpiry(value: ExpiryValue, now: Date): Expiry {
  if (value.choice === 'never') return { kind: 'never' };
  if (value.choice === 'custom') return customDay(value.custom, now);
  return { kind: 'day', day: presetDay(value.choice, now) };
}

/** What the server stores: the end of that local day, so the token works all of it. */
export const expiresAtOf = (day: Date) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59, 999).toISOString();
