import {
  type JsonValue,
  type NodeInstance,
  parseScriptHeader,
  SCRIPT_FACT_FIELDS,
  SCRIPT_LIMITS,
  SCRIPT_TEMPLATE,
  SCRIPT_VALUE_TEMPLATE,
  type ScriptParam,
  scriptEntry,
  scriptFileOutputs,
  scriptValueTypeText,
} from '@transcoda/shared';
import { lazy, Suspense, useEffect, useId, useRef } from 'react';
import { Disclosure } from '../../components/Disclosure.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ListboxSelect } from '../../components/ListboxSelect.tsx';
import { setSettings } from '../model/graph-ops.ts';
import type { NodeState } from '../model/issues.ts';
import type { InspectorDispatch } from './Inspector.tsx';
// Type only: erased, so the editor's chunk stays out of this one.
import type { ScriptCodeEditorProps } from './ScriptCodeEditor.tsx';

// The code editor (CodeMirror) is its own chunk, fetched the first time a Script node is selected.
// Until it is in, and if it fails to load, the code is a plain text field that works the same.
const ScriptCodeEditor = lazy(() =>
  import('./ScriptCodeEditor.tsx').then(
    (m) => ({ default: m.ScriptCodeEditor }),
    () => ({ default: ScriptCodeText }),
  ),
);

/** Script's settings, read leniently (no zod on settings in the browser). */
export interface ScriptSettings {
  script: string;
  params: Record<string, JsonValue>;
}

export function readScriptSettings(settings: JsonValue): ScriptSettings {
  const s =
    settings !== null && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
  const params = s.params;
  return {
    script: typeof s.script === 'string' ? s.script : '',
    params:
      params !== null && typeof params === 'object' && !Array.isArray(params)
        ? (params as Record<string, JsonValue>)
        : {},
  };
}

/**
 * Script's settings (docs/script-node.md): the code, the outputs, values and parameters its header
 * declares, the parameters' values and the facts it gets. Each value is a port on the node that a
 * later step's data input takes, so it is listed with its type. Without `workflows:scripts`
 * (`mayWrite` false) the code is shown read-only: the server refuses a save that changes it.
 */
export function ScriptInspector({
  instance,
  state,
  readOnly,
  mayWrite,
  dispatch,
  focusField = null,
}: {
  instance: NodeInstance;
  state: NodeState;
  readOnly: boolean;
  /** Whether the signed-in person may add or change code (`workflows:scripts`). */
  mayWrite: boolean;
  dispatch: InspectorDispatch;
  focusField?: string | null;
}) {
  const fieldId = useId();
  const id = instance.id;
  const settings = readScriptSettings(instance.settings);
  const header = parseScriptHeader(settings.script);
  const computes = scriptEntry(header) === 'compute';
  const codeLocked = readOnly || !mayWrite;

  const write = (next: ScriptSettings, key: string) =>
    dispatch((g) => setSettings(g, id, { script: next.script, params: next.params }), {
      coalesce: 'settings',
      key: `${id}:${key}`,
    });
  const setParam = (p: ScriptParam, value: JsonValue | undefined) => {
    const params = { ...settings.params };
    if (value === undefined) delete params[p.id];
    else params[p.id] = value;
    write({ ...settings, params }, `params.${p.id}`);
  };
  const scriptIssue = state.fieldIssues.get('script')?.[0] ?? null;
  const codeProps: ScriptCodeEditorProps = {
    id: `${fieldId}-code`,
    value: settings.script,
    readOnly: codeLocked,
    maxLength: SCRIPT_LIMITS.maxScriptChars,
    labelledBy: `${fieldId}-label`,
    describedBy: `${fieldId}-hint`,
    invalid: scriptIssue !== null,
    placeholderText: '// @output large Large\nfunction decide(facts, params) { … }',
    focus: focusField === 'script',
    onChange: (script) => write({ ...settings, script }, 'script'),
  };

  return (
    <div className="node-form script-inspector">
      <div className={scriptIssue ? 'tc-field has-issue' : 'tc-field'} data-field="script">
        <div className="tc-field-head">
          <label id={`${fieldId}-label`} htmlFor={`${fieldId}-code`} className="tc-field-label">
            Code
          </label>
          {settings.script === '' && !codeLocked && (
            <span className="script-examples">
              <button
                type="button"
                className="tc-field-clear"
                onClick={() => write({ ...settings, script: SCRIPT_TEMPLATE }, 'script')}
              >
                Start from the example
              </button>
              <button
                type="button"
                className="tc-field-clear"
                onClick={() => write({ ...settings, script: SCRIPT_VALUE_TEMPLATE }, 'script')}
              >
                Example that computes a value
              </button>
            </span>
          )}
        </div>
        <Suspense fallback={<ScriptCodeText {...codeProps} />}>
          <ScriptCodeEditor {...codeProps} />
        </Suspense>
        <span id={`${fieldId}-hint`} className="tc-field-hint">
          {!mayWrite && !readOnly
            ? 'Only an admin can change the code (the workflows:scripts permission)'
            : computes
              ? 'compute(facts, params) returns an object with a key per value. “Try this node” on the canvas runs it on a file in a dry run.'
              : 'decide(facts, params) returns the id of an output. “Try this node” on the canvas runs it on a file in a dry run.'}
          {!codeLocked &&
            ' Ctrl+Space suggests facts, params and outputs. Tab indents; Escape, then Tab, leaves the code.'}
        </span>
        {scriptIssue && (
          <p className="tc-field-issue">
            <Icon name="alert" size={14} round />
            {scriptIssue.message}
          </p>
        )}
      </div>

      <div className="tc-field">
        <div className="tc-field-head">
          <span className="tc-field-label">Outputs</span>
        </div>
        <ul className="script-outputs">
          {scriptFileOutputs(header).map((o) => (
            <li key={o.id}>
              <span>{o.label}</span> <code>{o.id}</code>
            </li>
          ))}
          <li>
            <span>Error</span>{' '}
            <span className="tc-field-hint">a throw, a timeout or a bad answer</span>
          </li>
        </ul>
      </div>

      {header.values.length > 0 && (
        <div className="tc-field">
          <div className="tc-field-head">
            <span className="tc-field-label">Values</span>
          </div>
          <ul className="script-outputs" aria-label="Values">
            {header.values.map((v) => (
              <li key={v.id}>
                <span>{v.label}</span> <code>{v.id}</code>{' '}
                <span className="tc-field-notset">{scriptValueTypeText(v)}</span>
              </li>
            ))}
          </ul>
          <span className="tc-field-hint">
            Connect a value’s port to a later step’s input of the same type. On Error they are
            unknown.
          </span>
        </div>
      )}

      {header.params.map((p) => (
        <ParamField
          key={p.id}
          param={p}
          value={settings.params[p.id]}
          issue={state.fieldIssues.get(`params.${p.id}`)?.[0]?.message ?? null}
          readOnly={readOnly}
          onChange={(v) => setParam(p, v)}
        />
      ))}

      <Disclosure title="Facts the script gets" className="inspector-section">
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
        <p className="tc-field-hint">
          Read only. Limits per run: {SCRIPT_LIMITS.cpuMs} ms, {SCRIPT_LIMITS.memoryMb} MB,{' '}
          {SCRIPT_LIMITS.maxLogLines} console lines.
        </p>
      </Disclosure>
    </div>
  );
}

/** The code as a plain text field: while the editor loads, or when it could not be loaded. */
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
      rows={14}
      maxLength={p.maxLength}
      aria-describedby={p.describedBy}
      aria-invalid={p.invalid ? true : undefined}
      placeholder={p.placeholderText}
      onChange={(e) => p.onChange(e.target.value)}
    />
  );
}

function ParamField({
  param,
  value,
  issue,
  readOnly,
  onChange,
}: {
  param: ScriptParam;
  value: JsonValue | undefined;
  issue: string | null;
  readOnly: boolean;
  onChange: (value: JsonValue | undefined) => void;
}) {
  const fieldId = useId();
  return (
    <div className={issue ? 'tc-field has-issue' : 'tc-field'} data-field={`params.${param.id}`}>
      <div className="tc-field-head">
        <label id={`${fieldId}-label`} htmlFor={fieldId} className="tc-field-label">
          {param.label}
        </label>
        <span className="tc-field-notset">
          <code>params.{param.id}</code>
        </span>
      </div>
      {param.type === 'boolean' ? (
        <ListboxSelect
          label={param.label}
          labelledBy={`${fieldId}-label`}
          variant="field"
          value={value === true ? 'yes' : value === false ? 'no' : ''}
          options={[
            { value: '', label: 'Not set' },
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
          ]}
          disabled={readOnly}
          invalid={issue !== null}
          onChange={(v) => onChange(v === '' ? undefined : v === 'yes')}
        />
      ) : (
        <input
          id={fieldId}
          className="input tc-input"
          type={param.type === 'number' ? 'number' : 'text'}
          {...(param.type === 'number' ? { inputMode: 'decimal' as const } : {})}
          value={typeof value === 'number' || typeof value === 'string' ? value : ''}
          placeholder="Not set"
          readOnly={readOnly}
          aria-invalid={issue ? true : undefined}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === '') onChange(undefined);
            else if (param.type === 'number') {
              const n = Number(raw);
              onChange(Number.isFinite(n) ? n : raw);
            } else onChange(raw);
          }}
        />
      )}
      {issue && (
        <p className="tc-field-issue">
          <Icon name="alert" size={14} round />
          {issue}
        </p>
      )}
    </div>
  );
}
