import {
  type JsonValue,
  type NodeInstance,
  parseScriptHeader,
  SCRIPT_TEMPLATE,
  SCRIPT_VALUE_TEMPLATE,
  type ScriptParam,
  scriptEntry,
  scriptFileOutputs,
  scriptValueTypeText,
} from '@transcoda/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { ListboxSelect } from '../../components/ListboxSelect.tsx';
import { setSettings } from '../model/graph-ops.ts';
import type { NodeState } from '../model/issues.ts';
import type { InspectorDispatch } from './Inspector.tsx';
import { ScriptCodeOverlay } from './ScriptCodeOverlay.tsx';

/** Lines of code the inspector's preview shows; the overlay has the rest. */
export const PREVIEW_LINES = 8;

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
 * Script's settings (docs/script-node.md): a preview of the code, the outputs, values and
 * parameters its header declares and the parameters' values. Each value is a port on the node that
 * a later step's data input takes, so it is listed with its type. The code is written in a
 * window-sized overlay ("Edit code", ScriptCodeOverlay), never in the narrow column. Without
 * `workflows:scripts` (`mayWrite` false) the overlay is read-only ("View code"): the server refuses
 * a save that changes the code.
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
  const [editing, setEditing] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusField === 'script') opener.current?.focus();
  }, [focusField]);
  const lockedNote = !mayWrite && !readOnly ? ONLY_ADMIN : null;

  return (
    <div className="node-form script-inspector">
      <div className={scriptIssue ? 'tc-field has-issue' : 'tc-field'} data-field="script">
        <div className="tc-field-head">
          <span id={`${fieldId}-label`} className="tc-field-label">
            Code
          </span>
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
        <ScriptPreview code={settings.script} labelledBy={`${fieldId}-label`} />
        <button
          ref={opener}
          type="button"
          className="btn btn-secondary btn-sm script-edit-code"
          aria-describedby={`${fieldId}-hint`}
          aria-invalid={scriptIssue ? true : undefined}
          onClick={() => setEditing(true)}
        >
          <Icon name="code" size={16} />
          {codeLocked ? 'View code' : 'Edit code'}
        </button>
        <span id={`${fieldId}-hint`} className="tc-field-hint">
          {lockedNote ??
            (computes
              ? 'compute(facts, params) returns an object with a key per value. “Try this node” on the canvas runs it on a file in a dry run.'
              : 'decide(facts, params) returns the id of an output. “Try this node” on the canvas runs it on a file in a dry run.')}
        </span>
        {scriptIssue && (
          <p className="tc-field-issue">
            <Icon name="alert" size={14} round />
            {scriptIssue.message}
          </p>
        )}
        {editing && (
          <ScriptCodeOverlay
            value={settings.script}
            readOnly={codeLocked}
            lockedNote={lockedNote}
            onApply={(script) => write({ ...settings, script }, 'script')}
            onClose={() => setEditing(false)}
            returnFocusTo={opener}
          />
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
    </div>
  );
}

const ONLY_ADMIN = 'Only an admin can change the code (the workflows:scripts permission)';

const DIRECTIVE = /^(\s*\/\/\s*)(@(?:output|param|value))\b(.*)$/;

/**
 * The first lines of the code, read-only, with comments and the header's words drawn apart (a few
 * classes, no parser: the editor's chunk loads only with the overlay).
 */
function ScriptPreview({ code, labelledBy }: { code: string; labelledBy: string }) {
  if (code === '') {
    return <p className="script-preview script-preview-empty">No code yet</p>;
  }
  const all = code.replace(/\n$/, '').split('\n');
  const more = all.length - PREVIEW_LINES;
  // Keyed by line number: equal lines repeat.
  const lines = all.slice(0, PREVIEW_LINES).map((text, at) => ({ number: at + 1, text }));
  return (
    <figure className="script-preview" aria-labelledby={labelledBy}>
      <pre>
        {lines.map((l) => (
          <PreviewLine key={l.number} line={l.text} />
        ))}
      </pre>
      {more > 0 && (
        <p className="script-preview-more">{more === 1 ? '1 more line' : `${more} more lines`}</p>
      )}
    </figure>
  );
}

function PreviewLine({ line }: { line: string }) {
  const directive = DIRECTIVE.exec(line);
  if (directive) {
    return (
      <span className="tok-comment">
        {directive[1]}
        <span className="script-preview-directive">{directive[2]}</span>
        {directive[3]}
        {'\n'}
      </span>
    );
  }
  if (line.trimStart().startsWith('//')) {
    return <span className="tok-comment">{`${line}\n`}</span>;
  }
  return <span>{`${line}\n`}</span>;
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
