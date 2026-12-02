import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import { ScriptInspector } from './ScriptInspector.tsx';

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

/** The code editor, once its chunk is in (until then the code is a plain text field). */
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

  it('shows the outputs and the parameters the header declares, and writes their values', async () => {
    const { lastSettings } = renderNode({ script: CODE, params: {} });
    expect((await code()).view.state.doc.toString()).toBe(CODE);
    const outputs = screen.getByText('Big file').closest('ul');
    expect(outputs?.textContent).toContain('Small file');
    expect(outputs?.textContent).toContain('Error');
    fireEvent.change(screen.getByLabelText('Minimum size (GB)'), { target: { value: '4.5' } });
    expect(lastSettings()).toEqual({ script: CODE, params: { minGb: 4.5 } });
    pickListboxOption(listboxButton('Strict'), 'Yes');
    expect(lastSettings()).toEqual({ script: CODE, params: { strict: true } });
  });

  it('edits the code in a code editor that says how to leave it', async () => {
    const { lastSettings } = renderNode({ script: CODE, params: { minGb: 2 } });
    const { content, view } = await code();
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: '// @output a A' },
        userEvent: 'input.type',
      }),
    );
    expect(lastSettings()).toEqual({ script: '// @output a A', params: { minGb: 2 } });
    const hint = document.getElementById(content.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Escape, then Tab, leaves the code');
  });

  it('without workflows:scripts the code is read-only and says who can change it', async () => {
    renderNode({ script: CODE, params: {} }, { mayWrite: false });
    const { content, view } = await code();
    expect(view.state.readOnly).toBe(true);
    expect(content.getAttribute('aria-readonly')).toBe('true');
    expect(
      screen.getByText('Only an admin can change the code (the workflows:scripts permission)'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start from the example' })).toBeNull();
    // Parameter values are settings, not code: anyone who edits the workflow may set them.
    expect((screen.getByLabelText('Minimum size (GB)') as HTMLInputElement).readOnly).toBe(false);
  });

  it('lists the facts a script gets', () => {
    renderNode({ script: CODE, params: {} });
    fireEvent.click(screen.getByRole('button', { name: /Facts the script gets/ }));
    expect(screen.getByText('facts.file.sizeBytes')).toBeTruthy();
    expect(screen.getByText('facts.steps')).toBeTruthy();
  });
});
