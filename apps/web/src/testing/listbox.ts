import { fireEvent, screen, within } from '@testing-library/react';

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The label alone, or the label and then the value. */
const named = (label: string) => new RegExp(`^${escapeRegExp(label)}(\\s|$)`);

/**
 * A ListboxSelect's button by its label. Its accessible name is the label, then the value shown
 * ("Workflow This workflow"), as a native select's label and value read.
 */
export function listboxButton(label: string, container: HTMLElement = document.body) {
  return within(container).getByRole('button', { name: named(label) }) as HTMLButtonElement;
}

/** The same, once it appears (a list still loading). */
export async function findListboxButton(label: string, container: HTMLElement = document.body) {
  return (await within(container).findByRole('button', {
    name: named(label),
  })) as HTMLButtonElement;
}

/** Every ListboxSelect button with this label (the card's and the inspector's). */
export function allListboxButtons(label: string, container: HTMLElement = document.body) {
  return within(container).queryAllByRole('button', { name: named(label) });
}

/** Any ListboxSelect button in the container, or null: the control is not drawn at all. */
export const anyListbox = (container: HTMLElement = document.body) =>
  container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');

/** The value the button shows (an option's label, or the placeholder). */
export const listboxValue = (button: HTMLElement) => button.textContent ?? '';

/** The option labels, read by opening the list and closing it again with Escape. */
export function listboxOptions(button: HTMLElement): string[] {
  fireEvent.click(button);
  const list = screen.getByRole('listbox');
  const labels = within(list)
    .getAllByRole('option')
    .map((o) => o.textContent ?? '');
  fireEvent.keyDown(list, { key: 'Escape' });
  return labels;
}

/** The label of the option marked selected, or null (opens and closes the list). */
export function listboxSelected(button: HTMLElement): string | null {
  fireEvent.click(button);
  const list = screen.getByRole('listbox');
  const selected = within(list)
    .getAllByRole('option')
    .find((o) => o.getAttribute('aria-selected') === 'true');
  fireEvent.keyDown(list, { key: 'Escape' });
  return selected?.textContent ?? null;
}

/** Opens the list and clicks the option with this label. */
export function pickListboxOption(button: HTMLElement, label: string) {
  fireEvent.click(button);
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: label }));
}
