import { useId } from 'react';
import { ListboxSelect } from '../components/ListboxSelect.tsx';
import { SegmentedSwitch } from '../components/SegmentedSwitch.tsx';
import { dateFieldOrder, dateMonthNames, fmtDate } from '../lib/time.ts';
import {
  type CustomDate,
  customFrom,
  EXPIRY_OPTIONS,
  type Expiry,
  type ExpiryChoice,
  type ExpiryValue,
  presetDay,
  resolveExpiry,
} from './token-expiry.ts';

/**
 * The API token form's "Expires": quick choices, or "Custom date" with day, month and year in the
 * order and month names the app writes dates in. The day it means is always shown as text.
 */
export function ExpiryField({
  value,
  expiry,
  now,
  onChange,
}: {
  value: ExpiryValue;
  /** `resolveExpiry(value, now)`, which the form also needs. */
  expiry: Expiry;
  now: Date;
  onChange(value: ExpiryValue): void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const invalid = expiry.kind === 'invalid';

  function choose(choice: ExpiryChoice) {
    if (choice === 'custom' && value.choice !== 'custom') {
      // Start the custom day from the day picked so far, so it only needs a nudge.
      const from = resolveExpiry(value, now);
      const seed = from.kind === 'day' ? from.day : presetDay('30d', now);
      onChange({ choice, custom: customFrom(seed) });
      return;
    }
    onChange({ ...value, choice });
  }

  const set = (part: keyof CustomDate, v: string) =>
    onChange({ ...value, custom: { ...value.custom, [part]: v } });

  const months = dateMonthNames().map((label, i) => ({ value: String(i + 1), label }));
  const parts = {
    day: (
      <div key="day" className="field expiry-day">
        <label htmlFor={`${id}-day`}>Day</label>
        <input
          id={`${id}-day`}
          className="input"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          aria-describedby={hintId}
          aria-invalid={invalid || undefined}
          value={value.custom.day}
          onChange={(e) => set('day', e.target.value.replace(/\D/g, ''))}
        />
      </div>
    ),
    month: (
      <div key="month" className="expiry-month">
        <ListboxSelect
          label="Month"
          visibleLabel
          value={value.custom.month}
          options={months}
          onChange={(v) => set('month', v)}
        />
      </div>
    ),
    year: (
      <div key="year" className="field expiry-year">
        <label htmlFor={`${id}-year`}>Year</label>
        <input
          id={`${id}-year`}
          className="input"
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          aria-describedby={hintId}
          aria-invalid={invalid || undefined}
          value={value.custom.year}
          onChange={(e) => set('year', e.target.value.replace(/\D/g, ''))}
        />
      </div>
    ),
  };

  return (
    <div className="field field-expires">
      {/* The radio group carries the same name; this is its visible label. */}
      <span className="field-label" aria-hidden="true">
        Expires
      </span>
      <SegmentedSwitch
        label="Expires"
        className="expiry-choices"
        value={value.choice}
        options={EXPIRY_OPTIONS}
        onChange={choose}
      />
      {value.choice === 'custom' ? (
        <fieldset className="expiry-date">
          <legend className="sr-only">Expiry date</legend>
          {dateFieldOrder().map((p) => parts[p])}
        </fieldset>
      ) : null}
      {invalid ? (
        <span id={hintId} className="lib-field-error" role="alert">
          {expiry.message}
        </span>
      ) : (
        <span id={hintId} className="field-hint" aria-live="polite">
          {expiry.kind === 'day'
            ? `Works until the end of ${fmtDate(expiry.day.toISOString())}.`
            : 'The token never expires.'}
        </span>
      )}
    </div>
  );
}
