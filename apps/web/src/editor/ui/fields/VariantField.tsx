import { defaultsOf, type FieldDef } from '../../model/schema-fields.ts';
import { humanise } from '../../model/value-text.ts';
import { ChoiceControl } from './ChoiceControl.tsx';
import { Field, type FieldProps } from './Field.tsx';
import { type FieldControl, InnerFields, isJsonObject, type JsonObject } from './GroupField.tsx';

/** Variants up to this many are a segmented control, as for an enum. */
const SEGMENTED_MAX = 5;

/** The values of `from` that `to` has a field of the same kind for (kept across a switch). */
function kept(from: readonly FieldDef[], to: readonly FieldDef[], value: JsonObject | undefined) {
  const out: JsonObject = {};
  for (const field of to) {
    const old = from.find((f) => f.key === field.key);
    const v = value?.[field.key];
    if (old && v !== undefined && JSON.stringify(old.spec) === JSON.stringify(field.spec)) {
      out[field.key] = v;
    }
  }
  return out;
}

/**
 * A discriminated union: a choice of variant (segmented, or a select past five), then the chosen
 * variant's fields. Picking another variant stores it with its fields' defaults, keeping values of
 * fields both variants have in the same form. An unset value shows the default's variant.
 */
export function VariantField(props: FieldProps & { Control: FieldControl }) {
  const { def, value, onChange, readOnly, autoFocus, issues, Control } = props;
  if (def.spec.kind !== 'variant') return null;
  const { discriminator, variants } = def.spec;
  const object = isJsonObject(value)
    ? value
    : value === undefined && isJsonObject(def.default)
      ? def.default
      : undefined;
  const tag = object?.[discriminator];
  const current = variants.find((v) => v.value === tag);

  function pick(next: string) {
    const target = variants.find((v) => v.value === next);
    if (!target || target === current) return;
    onChange({
      ...defaultsOf(target.fields),
      ...kept(current?.fields ?? [], target.fields, object),
      [discriminator]: next,
    });
  }

  return (
    <Field {...props} labelling="group">
      {(ids) => (
        <>
          <ChoiceControl
            ids={ids}
            label={def.label}
            options={variants.map((v) => ({ value: v.value, label: humanise(v.value) }))}
            control={variants.length <= SEGMENTED_MAX ? 'segmented' : 'select'}
            value={current?.value}
            readOnly={readOnly}
            autoFocus={autoFocus}
            onChange={pick}
          />
          {current && current.fields.length > 0 ? (
            <div className="tc-subfields">
              <InnerFields
                fields={current.fields}
                path={def.key}
                value={object}
                issues={issues}
                readOnly={readOnly}
                Control={Control}
                onChange={(next) => onChange({ ...next, [discriminator]: current.value })}
              />
            </div>
          ) : null}
        </>
      )}
    </Field>
  );
}
