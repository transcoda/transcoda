import { humanise } from '../../model/value-text.ts';
import { ChoiceControl } from './ChoiceControl.tsx';
import { Field, type FieldProps } from './Field.tsx';

/**
 * An enum, or a choice of numbers: a segmented radio group (≤ 5 options) or a select
 * (`ChoiceControl`). An unset value shows the schema default, which the server applies; without
 * a default it selects nothing and the select shows "—".
 */
export function EnumField(props: FieldProps) {
  const { def, value, onChange, readOnly, autoFocus } = props;
  const { spec } = def;
  if (spec.kind !== 'enum' && spec.kind !== 'number-enum') return null;
  // Options travel as text; a number choice is stored as the number.
  const options =
    spec.kind === 'enum'
      ? spec.options.map((o) => ({ value: o, label: humanise(o) }))
      : spec.options.map((o) => ({ value: String(o), label: String(o) }));
  const known = (v: unknown): string | undefined =>
    (spec.kind === 'enum' ? typeof v === 'string' : typeof v === 'number') &&
    options.some((o) => o.value === String(v))
      ? String(v)
      : undefined;
  // Only an unset value falls back to the default: an invalid stored one selects nothing, so it
  // reads as the error it is (and a later edit does not quietly keep it behind the default).
  const shown = known(value) ?? (value === undefined ? known(def.default) : undefined);

  return (
    <Field {...props} labelling="group">
      {(ids) => (
        <ChoiceControl
          ids={ids}
          label={def.label}
          options={options}
          control={spec.control}
          value={shown}
          readOnly={readOnly}
          autoFocus={autoFocus}
          onChange={(v) => onChange(spec.kind === 'enum' ? v : Number(v))}
        />
      )}
    </Field>
  );
}
