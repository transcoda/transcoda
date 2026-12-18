import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  type JsonValue,
  type NodeInstance,
  SCRIPT_TEMPLATE,
  SCRIPT_TYPE,
  SCRIPT_VALUE_TEMPLATE,
  type WorkflowGraph,
} from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listboxButton, pickListboxOption } from '../../testing/listbox.ts';
import { nodeStateFor } from '../model/issues.ts';
import type { ApplyOptions, GraphOp } from './Canvas.tsx';
import { PREVIEW_LINES, ScriptInspector } from './ScriptInspector.tsx';

afterEach(cleanup);

const CODE = `// @output big Big file
// @output small Small file
// @param minGb number Minimum size (GB)
// @param strict boolean Strict
function decide() { return 'big'; }
`;

function renderNode(settings: JsonValue, opts: { mayWrite?: boolean; readOnly?: boolean } = {}) {
  const instance: NodeInstance = {
    id: 's',
    type: SCRIPT_TYPE,
    typeVersion: 1,
    settings,
    position: { x: 0, y: 0 },
  };
  const dispatch = vi.fn((_op: GraphOp, _opts?: ApplyOptions) => true);
  const graph: WorkflowGraph = {
    formatVersion: 2,
    kind: 'workflow',
    nodes: [instance],
    edges: [],
    groups: [],
  };
  render(
    <ScriptInspector
      instance={instance}
      state={nodeStateFor(instance.id, [])}
      readOnly={opts.readOnly ?? false}
      mayWrite={opts.mayWrite ?? true}
      dispatch={dispatch}
    />,
  );
  const lastSettings = (): JsonValue => {
    const op = dispatch.mock.calls.at(-1)?.[0];
    if (!op) throw new Error('nothing dispatched');
    const result = op(graph);
    if (!result.ok) throw new Error(result.refusal.reason);
    return result.graph.nodes[0]?.settings ?? null;
  };
  return { dispatch, lastSettings };
}

/** The overlay's code editor, once its chunk is in (until then the code is a plain text field). */
async function code() {
  await waitFor(() => expect(document.querySelector('.cm-content')).not.toBeNull());
  const content = screen.getByRole('textbox', { name: 'Code' });
  const editor = content.closest('.cm-editor');
  const view = editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null;
  if (view === null) throw new Error('no code editor');
  return { content, view };
}

describe('ScriptInspector', () => {
  it('an empty node starts from the example', () => {
    const { lastSettings } = renderNode({ script: '', params: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Start from the example' }));
    expect(lastSettings()).toEqual({ script: SCRIPT_TEMPLATE, params: {} });
  });

  it('an empty node can start from the example that computes a value', () => {
    const { lastSettings } = renderNode({ script: '', params: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Example that computes a value' }));
    expect(lastSettings()).toEqual({ script: SCRIPT_VALUE_TEMPLATE, params: {} });
  });

  it('lists the values the header declares with their types; a compute script leaves by Next', () => {
    renderNode({
      script: '// @value tier low|high? Size tier\n// @value gb number\nfunction compute() {}',
      params: {},
    });
    const values = screen.getByRole('list', { name: 'Values' });
    expect(values.textContent).toContain('Size tier');
    expect(values.textContent).toContain('low|high?');
    expect(values.textContent).toContain('gb gb number');
    const outputs = screen.getByText('Next').closest('ul');
    expect(outputs?.textContent).toContain('Error');
    expect(screen.getByText(/compute\(facts, params\) returns an object/)).toBeTruthy();
  });

  it('shows the outputs and the parameters the header declares, and writes their values', () => {
    const { lastSettings } = renderNode({ script: CODE, params: {} });
    const outputs = screen.getByText('Big file').closest('ul');
    expect(outputs?.textContent).toContain('Small file');
    expect(outputs?.textContent).toContain('Error');
    fireEvent.change(screen.getByLabelText('Minimum size (GB)'), { target: { value: '4.5' } });
    expect(lastSettings()).toEqual({ script: CODE, params: { minGb: 4.5 } });
    pickListboxOption(listboxButton('Strict'), 'Yes');
    expect(lastSettings()).toEqual({ script: CODE, params: { strict: true } });
  });

  it('previews the first lines of the code, and the editor waits for the overlay', () => {
    const long = `${CODE}${Array.from({ length: 6 }, (_, i) => `// line ${i}`).join('\n')}\n`;
    renderNode({ script: long, params: {} });
    const preview = document.querySelector('.script-preview pre');
    expect(preview?.textContent?.split('\n').filter(Boolean)).toHaveLength(PREVIEW_LINES);
    expect(preview?.textContent).toContain('// @output big Big file');
    expect(screen.getByText('3 more lines')).toBeTruthy();
    // The header's words stand out from the rest of the comment.
    expect(document.querySelector('.script-preview-directive')?.textContent).toBe('@output');
    expect(screen.getByRole('button', { name: 'Edit code' })).toBeTruthy();
    expect(document.querySelector('.cm-editor')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('an empty node says it has no code yet', () => {
    renderNode({ script: '', params: {} });
    expect(screen.getByText('No code yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit code' })).toBeTruthy();
  });

  it('Edit code opens the overlay; Apply writes the code into the node and returns focus', async () => {
    const { lastSettings, dispatch } = renderNode({ script: CODE, params: { minGb: 2 } });
    const button = screen.getByRole('button', { name: 'Edit code' });
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Script code' });
    const { view } = await code();
    expect(view.state.doc.toString()).toBe(CODE);
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: '// @output a A' },
        userEvent: 'input.type',
      }),
    );
    // A draft until applied.
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(lastSettings()).toEqual({ script: '// @output a A', params: { minGb: 2 } });
    expect(dispatch.mock.calls.at(-1)?.[1]).toEqual({ coalesce: 'settings', key: 's:script' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('without workflows:scripts the code is view-only and says who can change it', async () => {
    renderNode({ script: CODE, params: {} }, { mayWrite: false });
    const hint = 'Only an admin can change the code (the workflows:scripts permission)';
    expect(screen.getByText(hint)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit code' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start from the example' })).toBeNull();
    // Parameter values are settings, not code: anyone who edits the workflow may set them.
    expect((screen.getByLabelText('Minimum size (GB)') as HTMLInputElement).readOnly).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'View code' }));
    const dialog = screen.getByRole('dialog', { name: 'Script code (read only)' });
    const { content, view } = await code();
    expect(view.state.readOnly).toBe(true);
    expect(content.getAttribute('aria-readonly')).toBe('true');
    expect(within(dialog).getByText(hint)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  it('a read-only editor (a past version, a narrow window) only views the code', () => {
    renderNode({ script: CODE, params: {} }, { readOnly: true });
    expect(screen.getByRole('button', { name: 'View code' })).toBeTruthy();
    expect(screen.queryByText(/Only an admin/)).toBeNull();
  });

  it('an issue with the code is shown under the preview, and its field focus lands on the button', () => {
    const instance: NodeInstance = {
      id: 's',
      type: SCRIPT_TYPE,
      typeVersion: 1,
      settings: { script: CODE, params: {} },
      position: { x: 0, y: 0 },
    };
    render(
      <ScriptInspector
        instance={instance}
        state={nodeStateFor('s', [
          {
            severity: 'error',
            code: 'INVALID_SETTINGS',
            message: 'The code has a syntax error',
            nodeId: 's',
            settingPath: 'script',
          },
        ])}
        readOnly={false}
        mayWrite
        dispatch={vi.fn(() => true)}
        focusField="script"
      />,
    );
    expect(screen.getByText('The code has a syntax error')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit code' }));
  });
});
