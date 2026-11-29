import type { JsonValue } from '@transcoda/shared';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon.tsx';
import { defaultsOf } from '../../model/schema-fields.ts';
import { Field, type FieldProps } from './Field.tsx';
import { type FieldControl, InnerFields, isJsonObject } from './GroupField.tsx';

const FOCUSABLE = 'input, textarea, button:not(.tc-field-clear):not([tabindex="-1"])';

/** Messages for one row, relative to it: `1.from` → `from` for row 1. */
function rowIssues(issues: ReadonlyMap<string, string> | undefined, row: number) {
  const prefix = `${row}.`;
  return new Map(
    [...(issues ?? [])]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, message]) => [path.slice(prefix.length), message]),
  );
}

/**
 * A list of objects as rows, like the path-mapping rows: each entry is a block titled "Renames 1"
 * with its fields and a Remove button; "Add" appends a row with the fields' defaults and moves
 * focus into it, Remove moves focus to "Add". A server message for `renames.1.from` shows under
 * that row's field.
 */
export function ObjectListField(props: FieldProps & { Control: FieldControl }) {
  const { def, value, onChange, readOnly, issues, Control } = props;
  const listRef = useRef<HTMLFieldSetElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const [focusRow, setFocusRow] = useState<number | null>(null);

  useEffect(() => {
    if (focusRow === null) return;
    const row = listRef.current?.querySelectorAll(':scope > .tc-row')[focusRow];
    row?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    setFocusRow(null);
  }, [focusRow]);

  if (def.spec.kind !== 'object-list') return null;
  const { fields } = def.spec;
  const rows: JsonValue[] = Array.isArray(value) ? value : [];

  return (
    <Field {...props} labelling="group">
      {(ids) => (
        <fieldset
          ref={listRef}
          className="tc-rows"
          aria-labelledby={ids.labelId}
          aria-describedby={ids.describedBy}
        >
          {rows.map((row, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id; edited in place
            <fieldset key={i} className="tc-row">
              <legend className="tc-row-title">{`${def.label} ${i + 1}`}</legend>
              <InnerFields
                fields={fields}
                path={`${def.key}.${i}`}
                value={isJsonObject(row) ? row : {}}
                issues={rowIssues(issues, i)}
                readOnly={readOnly}
                Control={Control}
                onChange={(next) => onChange(rows.map((r, j) => (j === i ? next : r)))}
              />
              {!readOnly && (
                <div className="tc-row-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-label={`Remove ${def.label} ${i + 1}`}
                    title="Remove"
                    onClick={() => {
                      onChange(rows.filter((_, j) => j !== i));
                      addRef.current?.focus();
                    }}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              )}
            </fieldset>
          ))}
          {!readOnly && (
            <button
              ref={addRef}
              type="button"
              className="btn btn-secondary btn-sm tc-rows-add"
              aria-label={`Add to ${def.label}`}
              onClick={() => {
                onChange([...rows, defaultsOf(fields)]);
                setFocusRow(rows.length);
              }}
            >
              <Icon name="plus" size={14} />
              Add
            </button>
          )}
        </fieldset>
      )}
    </Field>
  );
}
