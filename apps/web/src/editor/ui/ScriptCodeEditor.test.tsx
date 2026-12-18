import { CompletionContext } from '@codemirror/autocomplete';
import { isolateHistory, undo } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { ensureSyntaxTree } from '@codemirror/language';
import { diagnosticCount, forceLinting } from '@codemirror/lint';
import { openSearchPanel } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ScriptCodeEditor,
  type ScriptCodeEditorProps,
  scriptCompletionSource,
  scriptTooltipSpace,
} from './ScriptCodeEditor.tsx';

afterEach(cleanup);

const CODE = `// @output large Large
// @output other Other
// @param minGb number Minimum size (GB)

function decide(facts, params) {
  return facts.file.sizeBytes > 1 ? 'large' : 'other';
}
`;

function renderEditor(props: Partial<ScriptCodeEditorProps> = {}) {
  const onChange = vi.fn<(value: string) => void>();
  const all: ScriptCodeEditorProps = {
    id: 'code',
    value: CODE,
    readOnly: false,
    maxLength: 20_000,
    labelledBy: 'code-label',
    describedBy: 'code-hint',
    invalid: false,
    placeholderText: '// @output large Large',
    focus: false,
    onChange,
    ...props,
  };
  const ui = (p: ScriptCodeEditorProps) => (
    <div>
      <span id="code-label">Code</span>
      <ScriptCodeEditor {...p} />
      <span id="code-hint">Tab indents</span>
    </div>
  );
  const r = render(ui(all));
  const content = screen.getByRole('textbox', { name: 'Code' });
  const editor = content.closest('.cm-editor');
  const view = editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null;
  if (view === null) throw new Error('no editor');
  const rerender = (next: Partial<ScriptCodeEditorProps>) => r.rerender(ui({ ...all, ...next }));
  return { content, view, onChange, rerender };
}

/** What the completion source offers at the `‸` in `text`, as CodeMirror would ask. */
function complete(text: string, explicit = false) {
  const pos = text.indexOf('‸');
  const state = EditorState.create({ doc: text.replace('‸', ''), extensions: [javascript()] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const result = scriptCompletionSource(new CompletionContext(state, pos, explicit));
  return result?.options.map((o) => o.label) ?? null;
}

describe('ScriptCodeEditor', () => {
  it('is a text box named by its label and described by its hint, holding the code', () => {
    const { content } = renderEditor();
    expect(content.getAttribute('aria-describedby')).toBe('code-hint');
    expect(content.getAttribute('aria-multiline')).toBe('true');
    expect(content.id).toBe('code');
    expect(content.textContent).toContain('function decide(facts, params) {');
  });

  it('highlights JavaScript and the header words', () => {
    const { content } = renderEditor();
    expect(content.querySelector('.tok-keyword')?.textContent).toBe('function');
    expect(content.querySelector('.tok-string')?.textContent).toBe("'large'");
    const directives = [...content.querySelectorAll('.cm-script-directive')].map(
      (e) => e.textContent,
    );
    expect(directives).toEqual(['@output', '@output', '@param']);
  });

  it('passes an edit on, and takes a new value without passing it back', () => {
    const { view, onChange, rerender } = renderEditor();
    act(() =>
      view.dispatch({ changes: { from: 0, insert: '// note\n' }, userEvent: 'input.type' }),
    );
    expect(onChange).toHaveBeenLastCalledWith(`// note\n${CODE}`);
    onChange.mockClear();
    rerender({ value: '// @output a A\n' });
    expect(view.state.doc.toString()).toBe('// @output a A\n');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps the code within the length the server allows', () => {
    const { view, onChange } = renderEditor({ value: 'abc', maxLength: 5 });
    act(() => view.dispatch({ changes: { from: 3, insert: 'defg' }, userEvent: 'input.type' }));
    expect(view.state.doc.toString()).toBe('abc');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('read-only: says so, and takes no edit; invalid: says so', () => {
    const { content, view, rerender } = renderEditor({ readOnly: true });
    expect(content.getAttribute('aria-readonly')).toBe('true');
    expect(view.state.readOnly).toBe(true);
    // Still focusable and selectable, so the code can be read with the keyboard.
    expect(content.getAttribute('contenteditable')).toBe('true');
    rerender({ readOnly: false, invalid: true });
    expect(view.state.readOnly).toBe(false);
    expect(content.getAttribute('aria-readonly')).toBeNull();
    expect(content.getAttribute('aria-invalid')).toBe('true');
  });

  it('marks the header problems validation would report on their lines', async () => {
    const { view } = renderEditor({
      value: '// @output a\n// @param n date\nfunction decide() {}',
    });
    act(() => forceLinting(view));
    await waitFor(() => expect(diagnosticCount(view.state)).toBe(1));
    await waitFor(() =>
      expect(view.dom.querySelector('.cm-lintRange-error')?.textContent).toBe('// @param n date'),
    );
  });

  it('takes focus when the overlay opens', () => {
    const { content, rerender } = renderEditor();
    rerender({ focus: true });
    expect(document.activeElement).toBe(content);
  });

  it('has line numbers, folding, the active line marked and search', () => {
    const { view } = renderEditor();
    expect(document.querySelector('.cm-lineNumbers')).not.toBeNull();
    expect(document.querySelector('.cm-foldGutter')).not.toBeNull();
    expect(document.querySelector('.cm-activeLine')).not.toBeNull();
    act(() => {
      openSearchPanel(view);
    });
    expect(screen.getByRole('textbox', { name: 'Find' })).toBeTruthy();
  });

  it('keeps its own undo history across edits', () => {
    const { view, onChange } = renderEditor();
    const type = (text: string) =>
      act(() =>
        view.dispatch({
          changes: { from: view.state.doc.length, insert: text },
          userEvent: 'input.type',
        }),
      );
    type('// one\n');
    // A new undo step: CodeMirror joins edits made close together.
    act(() => view.dispatch({ annotations: isolateHistory.of('full') }));
    type('// two\n');
    act(() => {
      undo(view);
    });
    expect(onChange).toHaveBeenLastCalledWith(`${CODE}// one\n`);
  });
});

describe('scriptTooltipSpace', () => {
  it('is the window less a margin on every side, so the completion list never touches its edge', () => {
    const root = document.documentElement;
    const width = vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(1440);
    const height = vi.spyOn(root, 'clientHeight', 'get').mockReturnValue(900);
    const view = new EditorView({ state: EditorState.create({ doc: '' }) });
    try {
      expect(scriptTooltipSpace(view)).toEqual({ top: 8, left: 8, right: 1432, bottom: 892 });
    } finally {
      view.destroy();
      width.mockRestore();
      height.mockRestore();
    }
  });
});

describe('scriptCompletionSource', () => {
  it('reads where the cursor is from the syntax tree', () => {
    const header = '// @output large\n// @param minGb number\n';
    expect(complete(`// @o‸`)).toEqual(['@output', '@param', '@value']);
    expect(complete(`${header}function decide(facts, params) {\n  if (facts.‸`)).toContain('audio');
    expect(complete(`${header}function decide(facts, params) {\n  return params.‸`)).toEqual([
      'minGb',
    ]);
    expect(complete(`${header}function decide() {\n  return 'l‸'\n}`)).toEqual(['large']);
    // facts. inside a string or a comment is text, not code.
    expect(complete(`${header}function decide() {\n  console.log('facts.‸')\n}`)).toBeNull();
    expect(complete(`${header}function decide() {\n  // facts.‸\n}`)).toBeNull();
  });
});
