import {
  type KeyboardEvent,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Icon } from './Icon.tsx';

export interface ListboxOption {
  value: string;
  label: string;
}

/** Letters typed within this long of each other search as one word, as in a native select. */
const TYPEAHEAD_MS = 500;

/**
 * The option a typed prefix points at, searching from the active option and wrapping around, or
 * -1. A new first letter starts after the active option, so typing one letter again steps
 * through the labels that start with it; a longer prefix may stay on the active option.
 */
export function typeaheadIndex(options: readonly ListboxOption[], typed: string, active: number) {
  const text = typed.toLowerCase();
  const repeated = [...text].every((c) => c === text[0]);
  const prefix = repeated ? text.slice(0, 1) : text;
  const start = repeated ? active + 1 : active;
  for (let i = 0; i < options.length; i++) {
    const at = (start + i) % options.length;
    if (options[at]?.label.toLowerCase().startsWith(prefix)) return at;
  }
  return -1;
}

/**
 * A custom dropdown with listbox semantics, styled like the action menus (`.row-menu-list`).
 * The button opens the list (click, Enter, Space, Arrow Down or Arrow Up, as a native select);
 * the list holds focus and points at the active option with `aria-activedescendant`. Arrows, Home
 * and End move, typed letters jump to the option that starts with them, Enter or Space picks,
 * Escape and Tab close; focus returns to the button.
 */
export function ListboxSelect({
  label,
  labelledBy,
  value,
  options,
  onChange,
  placeholder,
  visibleLabel = false,
  variant = visibleLabel ? 'field' : 'inline',
  className,
  describedBy,
  invalid = false,
  autoFocus = false,
  disabled = false,
  ref,
}: {
  /** The accessible name of the control (also the listbox's). */
  label: string;
  /**
   * The id of a label already on the page (an inspector field's own label). It names the button
   * and the list instead of `label`, which is then not drawn.
   */
  labelledBy?: string | undefined;
  value: string;
  options: readonly ListboxOption[];
  onChange(value: string): void;
  /**
   * The button's text while `value` is none of the options (unset): "—", "Choose a sub-workflow".
   * Without it the first option shows.
   */
  placeholder?: string;
  /**
   * A form field: the label shows above a full-width button (styled like the other fields)
   * instead of being screen-reader text beside a compact one.
   */
  visibleLabel?: boolean;
  /**
   * The button's look: `inline` compact (the Jobs filter), `field` full width like the text
   * inputs (the default with `visibleLabel`), `node` the small control on a node card.
   */
  variant?: 'inline' | 'field' | 'node';
  /** Extra classes on the wrapper (`nodrag nopan nokey nowheel` on the canvas). */
  className?: string;
  /** `aria-describedby` for the button: the field's hint and message. */
  describedBy?: string | undefined;
  /** The value has a problem; the field's message, in `describedBy`, says which. */
  invalid?: boolean;
  /** Focus the button when it mounts (the inspector focuses a field on request). */
  autoFocus?: boolean | undefined;
  /** A read-only form: the button shows the value and does not open. */
  disabled?: boolean;
  /** The button, for a form that moves focus to the field. */
  ref?: Ref<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const uid = useId();
  const labelId = labelledBy ?? `${uid}-label`;
  const buttonId = `${uid}-button`;
  const optionId = (i: number) => `${uid}-option-${i}`;
  const found = options.findIndex((o) => o.value === value);
  const selectedIndex = Math.max(0, found);
  const shown =
    found < 0 && placeholder !== undefined ? placeholder : options[selectedIndex]?.label;
  useImperativeHandle(ref, () => button.current as HTMLButtonElement, []);

  useEffect(() => {
    if (autoFocus) button.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (!open) return;
    list.current?.focus();
    function onDown(e: MouseEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // A long list scrolls to keep the active option in view (jsdom has no scrollIntoView).
  const activeId = optionId(active);
  useEffect(() => {
    if (open) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeId]);

  function openList() {
    if (disabled || options.length === 0) return;
    setActive(selectedIndex);
    typed.current = { text: '', at: 0 };
    setOpen(true);
  }

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  function pick(i: number) {
    const o = options[i];
    close();
    if (o && o.value !== value) onChange(o.value);
  }

  function onButtonKeyDown(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    openList();
  }

  function typeahead(key: string) {
    const now = Date.now();
    const text = now - typed.current.at < TYPEAHEAD_MS ? typed.current.text + key : key;
    typed.current = { text, at: now };
    const next = typeaheadIndex(options, text, active);
    if (next >= 0) setActive(next);
  }

  function onKeyDown(e: KeyboardEvent) {
    const last = options.length - 1;
    switch (e.key) {
      case 'ArrowDown':
        setActive((a) => Math.min(a + 1, last));
        break;
      case 'ArrowUp':
        setActive((a) => Math.max(a - 1, 0));
        break;
      case 'Home':
        setActive(0);
        break;
      case 'End':
        setActive(last);
        break;
      case 'Enter':
      case ' ':
        pick(active);
        break;
      case 'Escape':
        // Only the list closes; a dialog around it stays.
        e.stopPropagation();
        close();
        break;
      case 'Tab':
        setOpen(false);
        return;
      default:
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
        typeahead(e.key);
    }
    e.preventDefault();
  }

  const wrapper = ['row-menu listbox-select', `listbox-select-${variant}`, className]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={wrapper} ref={root}>
      {labelledBy === undefined && (
        <span id={labelId} className={visibleLabel ? 'listbox-select-label' : 'sr-only'}>
          {label}
        </span>
      )}
      <button
        ref={button}
        id={buttonId}
        type="button"
        className={
          variant === 'node' ? 'listbox-select-button' : 'btn btn-secondary listbox-select-button'
        }
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${buttonId}`}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onButtonKeyDown}
      >
        <span className="listbox-select-value">{shown}</span>
        <Icon name="chevron-down" size={16} />
      </button>
      {open ? (
        <div
          ref={list}
          className="row-menu-list listbox-select-list"
          role="listbox"
          tabIndex={0}
          aria-labelledby={labelId}
          aria-activedescendant={activeId}
          onKeyDown={onKeyDown}
        >
          {options.map((o, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled by the listbox (activedescendant pattern).
            <div
              key={o.value}
              id={optionId(i)}
              role="option"
              tabIndex={-1}
              aria-selected={o.value === value}
              className={`listbox-option${i === active ? ' is-active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(i)}
            >
              <span className="listbox-option-check">
                {o.value === value ? <Icon name="check" size={16} /> : null}
              </span>
              {o.label}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
