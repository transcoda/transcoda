import { ListboxSelect } from '../components/ListboxSelect.tsx';
import type { LibraryChoice } from '../hooks/use-libraries.ts';

export const MISSING_LIBRARY = 'Missing library';

/** The library a stored id names, or undefined when no library has that id. */
export const libraryName = (libraries: LibraryChoice[], id: string) =>
  libraries.find((l) => l.id === id)?.name;

/**
 * The one Library select, on the card and in the inspector: library names, "—" while unset, and a
 * stored id that no library has stays selected as "Missing library" rather than being dropped.
 */
export function LibrarySelect({
  libraries,
  label,
  labelledBy,
  value,
  variant,
  className,
  disabled,
  describedBy,
  invalid,
  autoFocus,
  onChange,
}: {
  libraries: LibraryChoice[];
  /** The accessible name when no label on the page names it (`labelledBy`). */
  label: string;
  labelledBy?: string | undefined;
  value: string;
  variant: 'field' | 'node';
  className?: string;
  disabled: boolean;
  describedBy?: string | undefined;
  invalid?: boolean;
  autoFocus?: boolean | undefined;
  onChange(libraryId: string): void;
}) {
  const missing = value !== '' && libraryName(libraries, value) === undefined;
  const options = [
    ...(missing ? [{ value, label: MISSING_LIBRARY }] : []),
    ...libraries.map((l) => ({ value: l.id, label: l.name })),
  ];
  return (
    <ListboxSelect
      label={label}
      labelledBy={labelledBy}
      value={value}
      options={options}
      placeholder="—"
      variant={variant}
      {...(className ? { className } : {})}
      disabled={disabled}
      describedBy={describedBy}
      invalid={invalid ?? false}
      autoFocus={autoFocus}
      onChange={onChange}
    />
  );
}
