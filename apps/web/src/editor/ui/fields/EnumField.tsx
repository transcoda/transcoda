import { humanise } from '../../model/value-text.ts';
import { ChoiceControl, type ChoiceOption } from './ChoiceControl.tsx';
import { Field, type FieldProps } from './Field.tsx';
import { type MissingNeeds, needText, useMissingNeeds } from './option-needs.ts';

/**
 * The note under a choice with unavailable options, one sentence per missing need: "FSRCNNX and
 * Anime4K need a Vulkan GPU: no Vulkan GPU was found."
 */
export function unavailableNote(
  options: readonly ChoiceOption[],
  needs: Record<string, string>,
  missing: MissingNeeds,
): string | null {
  const byNeed = new Map<string, string[]>();
  for (const o of options) {
    const need = needs[o.value];
    if (need === undefined || !missing.has(need)) continue;
    byNeed.set(need, [...(byNeed.get(need) ?? []), o.label]);
  }
  const sentences = [...byNeed].map(([need, labels]) => {
    const names =
      labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
    return `${names} need${labels.length === 1 ? 's' : ''} ${needText(need)}: ${missing.get(need)}.`;
  });
  return sentences.length > 0 ? sentences.join(' ') : null;
}

/**
 * An enum, or a choice of numbers: a segmented radio group (≤ 5 options) or a select
 * (`ChoiceControl`). An unset value shows the schema default, which the server applies; without
 * a default it selects nothing and the select shows "—". Options that need what this server
 * lacks (`optionNeeds`) are unavailable, with a note saying why.
 */
export function EnumField(props: FieldProps) {
  const { def, value, onChange, readOnly, autoFocus } = props;
  const { spec } = def;
  const missing = useMissingNeeds(def.optionNeeds !== undefined);
  if (spec.kind !== 'enum' && spec.kind !== 'number-enum') return null;
  const needs = def.optionNeeds ?? {};
  const unavailable = (o: string): string | undefined => {
    const need = needs[o];
    return need === undefined ? undefined : missing.get(need);
  };
  // Options travel as text; a number choice is stored as the number.
  const options: ChoiceOption[] =
    spec.kind === 'enum'
      ? spec.options.map((o) => ({ value: o, label: humanise(o), unavailable: unavailable(o) }))
      : spec.options.map((o) => ({ value: String(o), label: String(o) }));
  const note = unavailableNote(options, needs, missing);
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
        <>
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
          {note && <span className="tc-field-hint">{note}</span>}
        </>
      )}
    </Field>
  );
}
