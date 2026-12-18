import {
  parseScriptHeader,
  SCRIPT_FACT_FIELDS,
  SCRIPT_LIMITS,
  scriptEntry,
  scriptFileOutputs,
  scriptValueTypeText,
} from '@transcoda/shared';
import {
  type KeyboardEvent,
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Dialog } from '../../components/Dialog.tsx';
import { Disclosure } from '../../components/Disclosure.tsx';
import { Loading } from '../../components/Loading.tsx';
import { usePhone } from '../../lib/use-phone.ts';
// Type only: erased, so the editor's chunk stays out of this one.
import type { ScriptCodeEditorProps } from './ScriptCodeEditor.tsx';

// The code editor (CodeMirror) and the facts reference walked from the facts shape are their own
// chunk, fetched the first time the overlay opens. Until the editor is in the code is a plain text
// field that works the same; if it fails to load (a tab left open across an update asks for a
// chunk the new build no longer has), the field stays and says so.
const ScriptCodeEditor = lazy(() =>
  import('./ScriptCodeEditor.tsx').then(
    (m) => ({ default: m.ScriptCodeEditor }),
    () => ({ default: ScriptCodeUnloaded }),
  ),
);
// The reference comes with the editor's chunk: one chunk for the overlay, not two that would split
// what they share with the main one into a third.
const ScriptFactsReference = lazy(() =>
  import('./ScriptCodeEditor.tsx').then(
    (m) => ({ default: m.ScriptFactsReference }),
    () => ({ default: ScriptFactsList }),
  ),
);

/**
 * The Script node's code in a window-sized overlay (docs/script-node.md, "Writing one"): the code
 * editor with a side panel of what the header declares and the facts a script gets. Edits stay a
 * draft here until Apply (which closes the overlay) or Ctrl/Cmd+S (which keeps it open) hands them
 * to `onApply`, the same write the inspector's code field made; closing with an unapplied draft asks first. `readOnly` shows the
 * code without Apply (no `workflows:scripts`, a past version, a narrow window), and `lockedNote`
 * says why. Mount it only while open: the draft starts from `value` each time.
 */
export function ScriptCodeOverlay({
  value,
  readOnly,
  lockedNote,
  onApply,
  onClose,
  returnFocusTo,
}: {
  value: string;
  readOnly: boolean;
  lockedNote: string | null;
  onApply(script: string): void;
  onClose(): void;
  returnFocusTo: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const phone = usePhone();
  const [draft, setDraft] = useState(value);
  const [applied, setApplied] = useState(value);
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState(false);
  const dirty = !readOnly && draft !== applied;
  const header = parseScriptHeader(draft);

  const close = () => {
    if (dirty) setConfirming(true);
    else onClose();
  };
  const apply = () => {
    onApply(draft);
    setApplied(draft);
    setSaved(true);
  };
  function onKeyDown(e: KeyboardEvent<HTMLDialogElement>) {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || e.altKey || e.key.toLowerCase() !== 's') return;
    // Never the browser's own save dialog, and never the workflow's save behind the overlay.
    e.preventDefault();
    e.stopPropagation();
    if (!readOnly && !confirming) apply();
  }

  const editorProps: ScriptCodeEditorProps = {
    id: `${id}-code`,
    value: draft,
    readOnly,
    maxLength: SCRIPT_LIMITS.maxScriptChars,
    labelledBy: `${id}-label`,
    describedBy: `${id}-hint`,
    invalid: false,
    placeholderText: '// @output large Large\nfunction decide(facts, params) { … }',
    focus: true,
    onChange: (next) => {
      setDraft(next);
      setSaved(false);
    },
  };

  const side = <ScriptCodeSide header={header} />;
  return (
    <Dialog
      open
      full
      // The footer's Close does it (and Escape): one Close button, not two.
      showClose={false}
      title={readOnly ? 'Script code (read only)' : 'Script code'}
      onClose={close}
      onKeyDown={onKeyDown}
      returnFocusTo={returnFocusTo}
      describedBy={`${id}-hint`}
      footer={
        <>
          <span className="script-overlay-status" role="status">
            {dirty ? 'Not applied yet' : saved ? 'Applied to the node' : ''}
          </span>
          {readOnly ? (
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-secondary" onClick={close}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (dirty) onApply(draft);
                  onClose();
                }}
              >
                Apply
              </button>
            </>
          )}
        </>
      }
    >
      <div className="script-overlay">
        <div className="script-overlay-code">
          <span id={`${id}-label`} className="sr-only">
            Code
          </span>
          <Suspense fallback={<ScriptCodeText {...editorProps} />}>
            <ScriptCodeEditor {...editorProps} />
          </Suspense>
          <p id={`${id}-hint`} className="tc-field-hint">
            {lockedNote ??
              (scriptEntry(header) === 'compute'
                ? 'compute(facts, params) returns an object with a key per value.'
                : 'decide(facts, params) returns the id of an output.')}
            {!readOnly &&
              ' Ctrl+Space suggests facts, params and outputs; Ctrl/Cmd+F searches; Ctrl/Cmd+S applies. Tab indents; Ctrl+M (Shift+Alt+M on a Mac) makes Tab move focus instead.'}
          </p>
        </div>
        {phone ? (
          <Disclosure title="Outputs, params and facts" className="script-overlay-side">
            {side}
          </Disclosure>
        ) : (
          <aside className="script-overlay-side" aria-label="Outputs, params and facts">
            {side}
          </aside>
        )}
      </div>
      {confirming && (
        <Dialog
          open
          title="Discard your changes?"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                data-autofocus
                onClick={() => setConfirming(false)}
              >
                Keep editing
              </button>
              <button type="button" className="btn btn-danger" onClick={onClose}>
                Discard changes
              </button>
            </>
          }
        >
          <p>The code you changed since you last applied it is not in the node yet.</p>
        </Dialog>
      )}
    </Dialog>
  );
}

/** What the draft's header declares, then the facts reference. */
function ScriptCodeSide({ header }: { header: ReturnType<typeof parseScriptHeader> }) {
  return (
    <>
      <SideList title="Outputs">
        {scriptFileOutputs(header).map((o) => (
          <li key={o.id}>
            <span>{o.label}</span> <code>{o.id}</code>
          </li>
        ))}
        <li>
          <span>Error</span>{' '}
          <span className="tc-field-hint">a throw, a timeout or a bad answer</span>
        </li>
      </SideList>
      {header.params.length > 0 && (
        <SideList title="Params">
          {header.params.map((p) => (
            <li key={p.id}>
              <span>{p.label}</span> <code>params.{p.id}</code>{' '}
              <span className="tc-field-notset">{p.type}</span>
            </li>
          ))}
        </SideList>
      )}
      {header.values.length > 0 && (
        <SideList title="Values">
          {header.values.map((v) => (
            <li key={v.id}>
              <span>{v.label}</span> <code>{v.id}</code>{' '}
              <span className="tc-field-notset">{scriptValueTypeText(v)}</span>
            </li>
          ))}
        </SideList>
      )}
      <Disclosure title="Facts reference" className="inspector-section">
        <Suspense fallback={<Loading inline />}>
          <ScriptFactsReference />
        </Suspense>
      </Disclosure>
    </>
  );
}

function SideList({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="script-overlay-list">
      <h3 id={id} className="tc-field-label">
        {title}
      </h3>
      <ul className="script-outputs" aria-labelledby={id}>
        {children}
      </ul>
    </div>
  );
}

/** The facts reference without the facts shape: when its chunk could not be loaded. */
function ScriptFactsList() {
  return (
    <dl className="script-facts">
      {SCRIPT_FACT_FIELDS.map((f) => (
        <div key={f.path}>
          <dt>
            <code>{f.path}</code> <span className="tc-field-notset">{f.type}</span>
          </dt>
          <dd>{f.about}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The code as a plain text field: while the editor loads. */
function ScriptCodeText(p: ScriptCodeEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (p.focus) ref.current?.focus();
  }, [p.focus]);
  return (
    <textarea
      ref={ref}
      id={p.id}
      className="input tc-input script-code"
      value={p.value}
      readOnly={p.readOnly}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      maxLength={p.maxLength}
      aria-labelledby={p.labelledBy}
      aria-describedby={p.describedBy}
      aria-invalid={p.invalid ? true : undefined}
      placeholder={p.placeholderText}
      onChange={(e) => p.onChange(e.target.value)}
    />
  );
}

/** The plain text field when the editor's chunk could not be loaded, saying so. */
function ScriptCodeUnloaded(p: ScriptCodeEditorProps) {
  return (
    <>
      <ScriptCodeText {...p} />
      <p className="tc-field-hint" role="status">
        The code editor did not load, so this is a plain text field. Reload the page to try again.
      </p>
    </>
  );
}
