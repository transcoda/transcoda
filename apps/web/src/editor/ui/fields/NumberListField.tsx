import { type KeyboardEvent, useState } from 'react';
import { coerce } from '../../model/schema-fields.ts';
import { Field, type FieldProps } from './Field.tsx';

/**
 * A list of numbers as chips: Enter in the input adds the typed number (an integer list drops the
 * fraction), × removes one. Text that is not a number, or a number already listed, is not added.
 * An entry out of range is added; the field's message says what is wrong.
 */
export function NumberListField(props: FieldProps) {
  const { def, value, onChange, readOnly } = props;
  const [draft, setDraft] = useState('');
  if (def.spec.kind !== 'number-list') return null;
  const { integer } = def.spec;
  const list = Array.isArray(value) ? value.filter((v) => typeof v === 'number') : [];

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const entry = coerce({ kind: 'number', integer, slider: false }, draft);
    if (typeof entry !== 'number' || list.includes(entry)) return;
    onChange([...list, entry]);
    setDraft('');
  }

  return (
    <Field {...props} labelling="group">
      {(ids) => (
        <fieldset
          className="tc-chips"
          aria-labelledby={ids.labelId}
          aria-describedby={ids.describedBy}
        >
          {list.map((entry) => (
            <span key={entry} className="lang-chip">
              <span>{entry}</span>
              {!readOnly && (
                <button
                  type="button"
                  className="tc-chip-remove"
                  aria-label={`Remove ${entry}`}
                  onClick={() => onChange(list.filter((x) => x !== entry))}
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {!readOnly && (
            <input
              className="tc-chips-input"
              aria-label={`Add to ${def.label}`}
              placeholder="Add…"
              inputMode={integer ? 'numeric' : 'decimal'}
              value={draft}
              spellCheck={false}
              aria-invalid={ids.invalid || undefined}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
          )}
        </fieldset>
      )}
    </Field>
  );
}
