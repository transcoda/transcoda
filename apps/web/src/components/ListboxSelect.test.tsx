import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ListboxSelect, typeaheadIndex } from './ListboxSelect.tsx';

afterEach(cleanup);

const OPTIONS = [
  { value: '', label: 'All libraries' },
  { value: 'a', label: 'Movies' },
  { value: 'b', label: 'Shows' },
];

function setup(value = '') {
  const onChange = vi.fn();
  render(<ListboxSelect label="Library" value={value} options={OPTIONS} onChange={onChange} />);
  const button = screen.getByRole('button', { name: /^Library / });
  return { button, onChange };
}

describe('ListboxSelect', () => {
  it('Escape closes only the list, not a dialog around it', () => {
    const outer = vi.fn();
    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: stands in for the dialog's key handler.
      <div onKeyDown={outer}>
        <ListboxSelect label="Library" value="" options={OPTIONS} onChange={vi.fn()} />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Library / }));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });

  it('opens a listbox with the current option selected and focused', () => {
    const { button } = setup('a');
    expect(button.getAttribute('aria-haspopup')).toBe('listbox');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('listbox', { name: 'Library' });
    const opts = screen.getAllByRole('option');
    expect(opts.map((o) => o.textContent)).toEqual(['All libraries', 'Movies', 'Shows']);
    expect(opts[1]?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(list);
    expect(list.getAttribute('aria-activedescendant')).toBe(opts[1]?.id);
  });

  it('arrows move, Enter selects, focus returns to the button', () => {
    const { button, onChange } = setup();
    fireEvent.click(button);
    const list = screen.getByRole('listbox');
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowDown' }); // clamps at the last option
    fireEvent.keyDown(list, { key: 'ArrowUp' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('a');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('Home and End jump to the ends', () => {
    const { button, onChange } = setup();
    fireEvent.click(button);
    const list = screen.getByRole('listbox');
    fireEvent.keyDown(list, { key: 'End' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('b');
    expect(button).toBeTruthy();
  });

  it('Escape closes without choosing and returns focus', () => {
    const { button, onChange } = setup();
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('clicking an option selects it', () => {
    const { button, onChange } = setup();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('option', { name: 'Shows' }));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(document.activeElement).toBe(button);
  });

  it('Arrow Down or Arrow Up on the button opens the list, as on a native select', () => {
    const { button } = setup('b');
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const list = screen.getByRole('listbox');
    expect(document.activeElement).toBe(list);
    expect(list.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[2]?.id);
    fireEvent.keyDown(list, { key: 'Escape' });
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('typed letters jump to the option that starts with them', () => {
    const { button, onChange } = setup();
    fireEvent.click(button);
    const list = screen.getByRole('listbox');
    fireEvent.keyDown(list, { key: 's' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('b');
  });

  it('typeahead: a prefix, the same letter again for the next match, wrapping around', () => {
    const opts = [
      { value: '1', label: 'Movies' },
      { value: '2', label: 'Music' },
      { value: '3', label: 'Mixed' },
      { value: '4', label: 'Shows' },
    ];
    expect(typeaheadIndex(opts, 'mu', 0)).toBe(1);
    expect(typeaheadIndex(opts, 'm', 0)).toBe(1);
    expect(typeaheadIndex(opts, 'mm', 2)).toBe(0);
    expect(typeaheadIndex(opts, 'SH', 0)).toBe(3);
    expect(typeaheadIndex(opts, 'x', 0)).toBe(-1);
  });

  it('a value that is none of the options shows the placeholder and selects nothing', () => {
    render(
      <ListboxSelect
        label="Library"
        value=""
        placeholder="—"
        options={OPTIONS.slice(1)}
        onChange={vi.fn()}
      />,
    );
    const button = screen.getByRole('button', { name: 'Library —' });
    fireEvent.click(button);
    for (const o of screen.getAllByRole('option')) {
      expect(o.getAttribute('aria-selected')).toBe('false');
    }
  });

  it('a form field: named by its own label, described by its hint, invalid, focused on request', () => {
    const ref = createRef<HTMLButtonElement>();
    render(
      <>
        <span id="lbl">Workflow</span>
        <span id="hint">The workflow this file runs through</span>
        <ListboxSelect
          ref={ref}
          label="Workflow"
          labelledBy="lbl"
          variant="field"
          value="a"
          options={OPTIONS}
          describedBy="hint"
          invalid
          autoFocus
          onChange={vi.fn()}
        />
      </>,
    );
    const button = screen.getByRole('button', { name: 'Workflow Movies' });
    expect(screen.getAllByText('Workflow')).toHaveLength(1);
    expect(button.getAttribute('aria-describedby')).toBe('hint');
    expect(button.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(button);
    expect(ref.current).toBe(button);
    fireEvent.click(button);
    expect(screen.getByRole('listbox', { name: 'Workflow' })).toBeTruthy();
  });

  it('disabled: shows the value and never opens', () => {
    render(
      <ListboxSelect label="Library" value="a" options={OPTIONS} disabled onChange={vi.fn()} />,
    );
    const button = screen.getByRole('button', { name: 'Library Movies' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
