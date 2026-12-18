import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScriptCodeOverlay } from './ScriptCodeOverlay.tsx';

afterEach(cleanup);

const CODE = `// @output big Big file
// @output small Small file
// @param minGb number Minimum size (GB)
function decide() { return 'big'; }
`;

function renderOverlay(opts: { readOnly?: boolean; lockedNote?: string | null } = {}) {
  const onApply = vi.fn<(script: string) => void>();
  const onClose = vi.fn();
  render(
    <ScriptCodeOverlay
      value={CODE}
      readOnly={opts.readOnly ?? false}
      lockedNote={opts.lockedNote ?? null}
      onApply={onApply}
      onClose={onClose}
      returnFocusTo={createRef<HTMLElement>()}
    />,
  );
  return { onApply, onClose, dialog: screen.getByRole('dialog', { name: /^Script code/ }) };
}

async function editor() {
  await waitFor(() => expect(document.querySelector('.cm-content')).not.toBeNull());
  const content = screen.getByRole('textbox', { name: 'Code' });
  const view = EditorView.findFromDOM(content.closest('.cm-editor') as HTMLElement);
  if (view === null) throw new Error('no code editor');
  const replace = (text: string) =>
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        userEvent: 'input.type',
      }),
    );
  return { content, view, replace };
}

describe('ScriptCodeOverlay', () => {
  it('is a labelled dialog with the code in a focused editor, described by its keys', async () => {
    const { dialog } = renderOverlay();
    const { content, view } = await editor();
    expect(view.state.doc.toString()).toBe(CODE);
    expect(document.activeElement).toBe(content);
    expect(dialog.className).toContain('dialog-full');
    const hint = document.getElementById(dialog.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Ctrl/Cmd+S applies');
  });

  it('lists what the draft header declares, as it changes', async () => {
    renderOverlay();
    const side = screen.getByRole('complementary', { name: 'Outputs, params and facts' });
    const list = (name: string) => within(side).getByRole('list', { name });
    expect(list('Outputs').textContent).toContain('Big file');
    expect(list('Outputs').textContent).toContain('Error');
    expect(list('Params').textContent).toContain('params.minGb');
    expect(within(side).queryByRole('list', { name: 'Values' })).toBeNull();

    const { replace } = await editor();
    replace('// @output huge Huge\n// @value tier low|high Tier\nfunction decide() {}');
    expect(list('Outputs').textContent).toContain('Huge');
    expect(list('Values').textContent).toContain('low|high');
    expect(within(side).queryByRole('list', { name: 'Params' })).toBeNull();
  });

  it('lists every fact from the facts shape, element types once', async () => {
    renderOverlay();
    fireEvent.click(screen.getByRole('button', { name: /Facts reference/ }));
    const stream = await screen.findByRole('region', { name: 'Stream' });
    expect(within(stream).getByText('.pixelFormat')).toBeTruthy();
    expect(screen.getByText('facts.file.sizeBytes')).toBeTruthy();
    expect(screen.getByText('facts.library.name')).toBeTruthy();
    expect(screen.getAllByRole('region', { name: 'Stream' })).toHaveLength(1);
  });

  it('Ctrl/Cmd+S applies the draft and keeps the overlay open', async () => {
    const { onApply, onClose, dialog } = renderOverlay();
    const { content, replace } = await editor();
    replace('// @output a A');
    expect(within(dialog).getByRole('status').textContent).toBe('Not applied yet');
    const key = fireEvent.keyDown(content, { key: 's', ctrlKey: true });
    expect(key).toBe(false);
    expect(onApply).toHaveBeenCalledWith('// @output a A');
    expect(onClose).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('status').textContent).toBe('Applied to the node');
    // Applied: closing now asks nothing.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Apply hands the draft over and closes', async () => {
    const { onApply, onClose, dialog } = renderOverlay();
    (await editor()).replace('// @output b B');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith('// @output b B');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closing with changes not applied asks first; Keep editing keeps the draft', async () => {
    const { onApply, onClose, dialog } = renderOverlay();
    const { view, replace } = await editor();
    replace('// @output c C');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    const ask = screen.getByRole('dialog', { name: 'Discard your changes?' });
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: 'Keep editing' }));
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).toBeNull();
    expect(view.state.doc.toString()).toBe('// @output c C');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('closes without asking when nothing changed', async () => {
    const { onClose, dialog } = renderOverlay();
    await editor();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).toBeNull();
  });

  it('read-only: the code cannot change, there is no Apply, and the note says why', async () => {
    const note = 'Only an admin can change the code (the workflows:scripts permission)';
    const { onApply, dialog } = renderOverlay({ readOnly: true, lockedNote: note });
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Script code (read only)' })).toBe(dialog);
    const { content, view } = await editor();
    expect(view.state.readOnly).toBe(true);
    expect(content.getAttribute('aria-readonly')).toBe('true');
    expect(within(dialog).getByText(note)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Apply' })).toBeNull();
    fireEvent.keyDown(content, { key: 's', metaKey: true });
    expect(onApply).not.toHaveBeenCalled();
  });
});
