import type { KeyboardEvent } from 'react';
import { type ListboxOption, ListboxSelect } from '../../../components/ListboxSelect.tsx';
import type { FieldIds } from './Field.tsx';

const NEXT: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * One choice out of a few options, inside a field frame with `labelling="group"`: a segmented
 * radio group (arrow keys move the choice, one tab stop) or a select (`ListboxSelect`, the app's
 * one dropdown). `value` undefined selects nothing; the select then shows "—". Used for enums,
 * number choices and a discriminated union's variant.
 */
export function ChoiceControl({
  ids,
  label,
  options,
  control,
  value,
  onChange,
  readOnly,
  autoFocus,
}: {
  ids: FieldIds;
  label: string;
  options: readonly ListboxOption[];
  control: 'segmented' | 'select';
  value: string | undefined;
  onChange(value: string): void;
  readOnly: boolean;
  autoFocus?: boolean | undefined;
}) {
  if (control === 'select') {
    return (
      <ListboxSelect
        label={label}
        labelledBy={ids.labelId}
        variant="field"
        value={value ?? ''}
        placeholder="—"
        options={options}
        disabled={readOnly}
        describedBy={ids.describedBy}
        invalid={ids.invalid}
        autoFocus={autoFocus}
        onChange={onChange}
      />
    );
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const step = NEXT[e.key];
    if (step === undefined || readOnly) return;
    e.preventDefault();
    const next = (index + step + options.length) % options.length;
    const option = options[next];
    if (option === undefined) return;
    onChange(option.value);
    const group = e.currentTarget.parentElement;
    group?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }

  const tabStop = value ?? options[0]?.value;
  return (
    <div
      role="radiogroup"
      className="tc-segmented"
      aria-labelledby={ids.labelId}
      aria-describedby={ids.describedBy}
      aria-invalid={ids.invalid || undefined}
    >
      {options.map((o, i) => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control of buttons with a roving tab stop and arrow keys.
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === tabStop ? 0 : -1}
          disabled={readOnly}
          // biome-ignore lint/a11y/noAutofocus: the inspector focuses a field on request only
          autoFocus={autoFocus && o.value === tabStop}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
