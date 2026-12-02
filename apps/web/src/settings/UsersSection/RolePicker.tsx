import { ROLE_IDS, ROLES, type RoleId } from '@transcoda/shared';
import { useId } from 'react';

/** The roles to choose from, most powerful first, each with what it may do. */
export function RolePicker({
  value,
  onChange,
  legend = 'Role',
}: {
  value: RoleId;
  onChange(role: RoleId): void;
  legend?: string;
}) {
  const id = useId();
  return (
    <fieldset className="role-picker">
      <legend className="field-label">{legend}</legend>
      {ROLE_IDS.map((role) => (
        <label key={role} className="role-choice">
          <input
            type="radio"
            name={id}
            value={role}
            checked={value === role}
            aria-describedby={`${id}-${role}`}
            onChange={() => onChange(role)}
          />
          <span>
            <span className="role-choice-label">{ROLES[role].label}</span>
            <span id={`${id}-${role}`} className="role-choice-hint">
              {ROLES[role].description}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
