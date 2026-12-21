import type { KeyboardEvent } from 'react';
import { type ListboxOption, ListboxSelect } from '../../../components/ListboxSelect.tsx';
import type { FieldIds } from './Field.tsx';

const NEXT: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** An option, and why it cannot be chosen here (`unavailable`), if it cannot. */
export interface ChoiceOption extends ListboxOption {
  unavailable?: string | undefined;
}

/**
 * One choice out of a few options, inside a field frame with `labelling="group"`: a segmented
 * radio group (arrow keys move the choice, one tab stop) or a select (`ListboxSelect`, the app's
 * one dropdown). `value` undefined selects nothing; the select then shows "—". Used for enums,
 * number choices and a discriminated union's variant. An `unavailable` option cannot be picked:
 * its segment is disabled (it still shows as chosen when stored), and in a select its label says
 * so; the field says why.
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
  options: readonly ChoiceOption[];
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
        options={options.map((o) =>
          o.unavailable === undefined ? o : { ...o, label: `${o.label} (unavailable)` },
        )}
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
    // The next option that can be picked, skipping unavailable ones.
    let next = index;
    do next = (next + step + options.length) % options.length;
    while (next !== index && options[next]?.unavailable !== undefined);
    const option = options[next];
    if (option === undefined || next === index) return;
    onChange(option.value);
    const group = e.currentTarget.parentElement;
    group?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }

  // The checked option, unless it cannot be picked (a stored choice this server cannot run):
  // then the first that can, so Tab still reaches the group.
  const checked = options.find((o) => o.value === value);
  const tabStop =
    checked !== undefined && checked.unavailable === undefined
      ? checked.value
      : (options.find((o) => o.unavailable === undefined) ?? options[0])?.value;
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
          disabled={readOnly || o.unavailable !== undefined}
          title={o.unavailable}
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
