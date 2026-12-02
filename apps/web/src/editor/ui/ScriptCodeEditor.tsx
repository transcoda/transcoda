import {
  autocompletion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { javascript, javascriptLanguage } from '@codemirror/lang-javascript';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from '@codemirror/language';
import { linter, lintKeymap } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import {
  Annotation,
  Compartment,
  EditorState,
  type Extension,
  Transaction,
} from '@codemirror/state';
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  MatchDecorator,
  placeholder,
  type Rect,
  tooltips,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { useEffect, useRef } from 'react';
import { type ScriptCompletionWhere, scriptCompletions } from '../model/script-completions.ts';
import { scriptHeaderDiagnostics } from '../model/script-diagnostics.ts';

// The overlay's facts reference rides in this chunk (ScriptCodeOverlay loads both from here).
export { ScriptFactsReference } from './ScriptFactsReference.tsx';

// The Script node's code field (docs/script-node.md): CodeMirror 6 with JavaScript highlighting,
// suggestions for the header, `facts.`, `params.` and decide's or compute's answer
// (model/script-completions.ts), and the header's problems on their lines
// (model/script-diagnostics.ts), with line numbers, folding, search and the active line marked.
// ScriptCodeOverlay loads this module only when its overlay opens (React.lazy), so nobody else
// downloads the editor. It only edits text: nothing here evaluates the code, and the browser never
// runs it.

/** A change that came from the settings (undo, an example), not from typing here. */
const fromSettings = Annotation.define<boolean>();

/** Which part of the code the cursor is in, from the JavaScript syntax tree. */
function whereAt(state: EditorState, pos: number): ScriptCompletionWhere {
  const inner = syntaxTree(state).resolveInner(pos, -1);
  for (let node: typeof inner | null = inner; node !== null; node = node.parent) {
    if (node.name === 'LineComment' || node.name === 'BlockComment') return 'comment';
    if (node.name === 'String' || node.name === 'TemplateString') return 'string';
  }
  return 'code';
}

/** The completion source: `scriptCompletions` at the cursor, in CodeMirror's terms. */
export function scriptCompletionSource(context: CompletionContext): CompletionResult | null {
  const result = scriptCompletions(
    context.state.doc.toString(),
    context.pos,
    whereAt(context.state, context.pos),
    context.explicit,
  );
  if (result === null || result.options.length === 0) return null;
  return result;
}

/** How far the completion list and the other tooltips keep from the window's edges, in px. */
const TOOLTIP_MARGIN = 8;

/**
 * The room the editor's tooltips may use: the window less TOOLTIP_MARGIN on every side. The code
 * field sits at the window's right edge in the inspector, so CodeMirror's default (the whole
 * window) put the completion list flush against it. Together with the list's `width: max-content`
 * (styles/editor-script.css), which lets CodeMirror measure the list's real width and move it left,
 * the list stays inside the window with its type labels whole.
 */
export function scriptTooltipSpace(view: EditorView): Rect {
  const root = view.dom.ownerDocument.documentElement;
  return {
    top: TOOLTIP_MARGIN,
    left: TOOLTIP_MARGIN,
    right: root.clientWidth - TOOLTIP_MARGIN,
    bottom: root.clientHeight - TOOLTIP_MARGIN,
  };
}

/** `@output`, `@param` and `@value` in a header line, drawn apart from the rest of the comment. */
const directives = ViewPlugin.fromClass(
  class {
    decorations;
    private readonly matcher = new MatchDecorator({
      regexp: /^\s*\/\/\s*(@(?:output|param|value))\b/g,
      decorate: (add, from, _to, match) => {
        const word = match[1] ?? '';
        const start = from + match[0].length - word.length;
        add(start, start + word.length, Decoration.mark({ class: 'cm-script-directive' }));
      },
    });
    constructor(view: EditorView) {
      this.decorations = this.matcher.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.decorations = this.matcher.updateDeco(u, this.decorations);
    }
  },
  { decorations: (v) => v.decorations },
);

export interface ScriptCodeEditorProps {
  /** The id the visible label's `for` names. */
  id: string;
  value: string;
  readOnly: boolean;
  maxLength: number;
  /** The visible label's id: the editor's accessible name. */
  labelledBy: string;
  /** The hint's id. */
  describedBy: string;
  invalid: boolean;
  placeholderText: string;
  /** Focus the editor (the inspector was opened at this field). */
  focus: boolean;
  onChange(value: string): void;
}

type Dynamic = Pick<
  ScriptCodeEditorProps,
  'id' | 'labelledBy' | 'describedBy' | 'invalid' | 'readOnly'
>;

function attributes(p: Dynamic): Extension {
  return [
    EditorState.readOnly.of(p.readOnly),
    EditorView.contentAttributes.of({
      id: p.id,
      'aria-labelledby': p.labelledBy,
      'aria-describedby': p.describedBy,
      ...(p.invalid ? { 'aria-invalid': 'true' } : {}),
      ...(p.readOnly ? { 'aria-readonly': 'true' } : {}),
      autocapitalize: 'off',
    }),
  ];
}

/** The extensions of a Script code editor; `dynamic` holds what follows the props. */
function extensions(
  props: ScriptCodeEditorProps,
  dynamic: Compartment,
  onDoc: (doc: string) => void,
) {
  return [
    lineNumbers(),
    foldGutter(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightSelectionMatches(),
    search({ top: true }),
    javascript(),
    javascriptLanguage.data.of({ autocomplete: scriptCompletionSource }),
    autocompletion({ icons: false }),
    tooltips({ tooltipSpace: scriptTooltipSpace }),
    syntaxHighlighting(classHighlighter),
    directives,
    linter((view) => scriptHeaderDiagnostics(view.state.doc.toString()), { delay: 300 }),
    placeholder(props.placeholderText),
    EditorState.tabSize.of(2),
    // The code is held to the same length the server allows (SCRIPT_LIMITS.maxScriptChars).
    EditorState.changeFilter.of(
      (tr) => tr.annotation(fromSettings) === true || tr.newDoc.length <= props.maxLength,
    ),
    // Tab indents; Ctrl+M (Shift+Alt+M on a Mac) makes Tab move focus on instead.
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      ...foldKeymap,
      ...completionKeymap,
      ...lintKeymap,
      indentWithTab,
    ]),
    EditorView.editorAttributes.of({ class: 'input tc-input script-code' }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && !u.transactions.some((t) => t.annotation(fromSettings))) {
        onDoc(u.state.doc.toString());
      }
    }),
    dynamic.of(attributes(props)),
  ];
}

/** The Script node's code, edited in CodeMirror. Controlled: `value` in, `onChange` out. */
export function ScriptCodeEditor(props: ScriptCodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const dynamic = useRef(new Compartment());
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;
  const first = useRef(props);

  useEffect(() => {
    const parent = host.current;
    if (parent === null) return;
    const v = new EditorView({
      parent,
      state: EditorState.create({
        doc: first.current.value,
        extensions: extensions(first.current, dynamic.current, (doc) => onChange.current(doc)),
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, []);

  // A value from outside (undo, an example, another node's settings) replaces the text; it is not
  // a step of the editor's own undo.
  useEffect(() => {
    const v = view.current;
    if (v === null || v.state.doc.toString() === props.value) return;
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: props.value },
      annotations: [fromSettings.of(true), Transaction.addToHistory.of(false)],
    });
  }, [props.value]);

  const { id, labelledBy, describedBy, invalid, readOnly } = props;
  useEffect(() => {
    view.current?.dispatch({
      effects: dynamic.current.reconfigure(
        attributes({ id, labelledBy, describedBy, invalid, readOnly }),
      ),
    });
  }, [id, labelledBy, describedBy, invalid, readOnly]);

  useEffect(() => {
    if (props.focus) view.current?.focus();
  }, [props.focus]);

  return <div ref={host} className="script-code-host" />;
}
