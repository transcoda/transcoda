import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  type JsonValue,
  type NodeInstance,
  SCRIPT_TEMPLATE,
  SCRIPT_TYPE,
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

const code = () => screen.getByLabelText('Code') as HTMLTextAreaElement;

describe('ScriptInspector', () => {
  it('an empty node starts from the example', () => {
    const { lastSettings } = renderNode({ script: '', params: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Start from the example' }));
    expect(lastSettings()).toEqual({ script: SCRIPT_TEMPLATE, params: {} });
  });

  it('shows the outputs and the parameters the header declares, and writes their values', () => {
    const { lastSettings } = renderNode({ script: CODE, params: {} });
    expect(code().value).toBe(CODE);
    const outputs = screen.getByText('Big file').closest('ul');
    expect(outputs?.textContent).toContain('Small file');
    expect(outputs?.textContent).toContain('Error');
    fireEvent.change(screen.getByLabelText('Minimum size (GB)'), { target: { value: '4.5' } });
    expect(lastSettings()).toEqual({ script: CODE, params: { minGb: 4.5 } });
    pickListboxOption(listboxButton('Strict'), 'Yes');
    expect(lastSettings()).toEqual({ script: CODE, params: { strict: true } });
  });

  it('edits the code', () => {
    const { lastSettings } = renderNode({ script: CODE, params: { minGb: 2 } });
    fireEvent.change(code(), { target: { value: '// @output a A' } });
    expect(lastSettings()).toEqual({ script: '// @output a A', params: { minGb: 2 } });
  });

  it('without workflows:scripts the code is read-only and says who can change it', () => {
    renderNode({ script: CODE, params: {} }, { mayWrite: false });
    expect(code().readOnly).toBe(true);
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
