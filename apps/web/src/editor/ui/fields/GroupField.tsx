import type { JsonValue } from '@transcoda/shared';
import type { ComponentType } from 'react';
import { clientIssue, type FieldDef, fieldShown, issuesFor } from '../../model/schema-fields.ts';
import { Field, type FieldProps } from './Field.tsx';

export type JsonObject = { [key: string]: JsonValue };

export function isJsonObject(v: JsonValue | undefined): v is JsonObject {
  return v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The control each inner field gets (`SettingField`). Passed in rather than imported, so the
 * controls for nested shapes and `SettingField` do not import each other.
 */
export type FieldControl = ComponentType<FieldProps>;

/**
 * The fields of one object: a nested setting, a list row, a variant. Each is the control its
 * schema asks for, with its `data-field` set to the full setting path (`server.port`) so the
 * inspector can focus it, the client's check while the object exists (an unset optional object
 * says nothing about its fields), else the server's message for its path. A field for another
 * value of a sibling (`x-transcoda-show-when`) is hidden unless it has a message.
 */
export function InnerFields({
  fields,
  path,
  value,
  issues,
  readOnly,
  onChange,
  Control,
}: {
  fields: readonly FieldDef[];
  /** The setting path of the object (`server`, `renames.1`). */
  path: string;
  value: JsonObject | undefined;
  /** Messages for paths inside the object, relative to it. */
  issues: ReadonlyMap<string, string> | undefined;
  readOnly: boolean;
  onChange(next: JsonObject): void;
  Control: FieldControl;
}) {
  const object = value ?? {};
  return fields.map((field) => {
    const v = value?.[field.key];
    const placed = issuesFor(field, issues ?? []);
    const issue = (value !== undefined ? clientIssue(field, v) : null) ?? placed.issue;
    if (issue === null && placed.inner.size === 0 && !fieldShown(field, object, [...fields])) {
      return null;
    }
    return (
      <Control
        key={field.key}
        def={{ ...field, key: `${path}.${field.key}` }}
        value={v}
        issue={issue}
        issues={placed.inner}
        readOnly={readOnly}
        onChange={(next) => {
          const out: JsonObject = { ...object };
          if (next === undefined) delete out[field.key];
          else out[field.key] = next;
          onChange(out);
        }}
      />
    );
  });
}

/**
 * A nested object (`z.object` as a setting): its fields as a group under the setting's label,
 * each with its own message (`server.port` under Port). An optional object with nothing left set
 * inside is unset again, so Clear and emptying every field mean the same.
 */
export function GroupField(props: FieldProps & { Control: FieldControl }) {
  const { def, value, onChange, readOnly, issues, Control } = props;
  if (def.spec.kind !== 'group') return null;
  const { fields } = def.spec;
  return (
    <Field {...props} labelling="group">
      {(ids) => (
        <fieldset
          className="tc-subfields"
          aria-labelledby={ids.labelId}
          aria-describedby={ids.describedBy}
        >
          <InnerFields
            fields={fields}
            path={def.key}
            value={isJsonObject(value) ? value : undefined}
            issues={issues}
            readOnly={readOnly}
            Control={Control}
            onChange={(next) =>
              onChange(Object.keys(next).length === 0 && !def.required ? undefined : next)
            }
          />
        </fieldset>
      )}
    </Field>
  );
}
