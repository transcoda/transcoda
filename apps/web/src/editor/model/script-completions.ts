import {
  parseScriptHeader,
  type ScriptHeader,
  type ScriptValue,
  scriptEntry,
  scriptFileOutputs,
  scriptValueTypeText,
} from '@transcoda/shared';
// Its own entry, so only the code editor's chunk carries the facts shape.
import { type ScriptFactNode, scriptFactAt } from '@transcoda/shared/script-facts';

// What the Script node's code field suggests as you type (docs/script-node.md): header lines and
// their types, `facts.` from the facts shape the server builds them with (SCRIPT_FACTS_SHAPE in
// @transcoda/shared), `params.` from the header's @param lines, and what decide or compute may
// return. Pure: ScriptCodeEditor adapts it to CodeMirror and says where the cursor is (code, a
// comment or a string) from the syntax tree. Nothing here runs the code.

/** Where the cursor is, from the syntax tree: in code, in a comment or in a string literal. */
export type ScriptCompletionWhere = 'code' | 'comment' | 'string';

/** One suggestion; the fields CodeMirror's `Completion` reads. */
export interface ScriptCompletion {
  label: string;
  /** CodeMirror's icon kind: property, method, keyword, type, constant, text. */
  type: string;
  detail?: string;
  info?: string;
  /** The text put in, when it is not the label. */
  apply?: string;
}

export interface ScriptCompletions {
  /** Where the replaced text starts. */
  from: number;
  options: ScriptCompletion[];
  /** While the typed text still matches this, the same list is filtered instead of asked again. */
  validFor: RegExp;
}

const WORD = /^[\w$]*$/;

const DIRECTIVES: ScriptCompletion[] = [
  {
    label: '@output',
    type: 'keyword',
    detail: '<id> [label]',
    info: 'An output the file can leave by: decide returns its id',
    apply: '@output ',
  },
  {
    label: '@param',
    type: 'keyword',
    detail: '<id> <type> [label]',
    info: 'A parameter set on the node; decide and compute read it as params.<id>',
    apply: '@param ',
  },
  {
    label: '@value',
    type: 'keyword',
    detail: '<id> <type> [label]',
    info: 'A value for later steps, on a port of its own',
    apply: '@value ',
  },
];

const PARAM_TYPES: ScriptCompletion[] = [
  { label: 'number', type: 'type', info: 'A number field' },
  { label: 'text', type: 'type', info: 'A text field' },
  { label: 'boolean', type: 'type', info: 'Yes or no' },
];

const VALUE_TYPES: ScriptCompletion[] = [
  { label: 'text', type: 'type', info: 'Text, up to 1,000 characters' },
  { label: 'number', type: 'type', info: 'A number' },
  { label: 'boolean', type: 'type', info: 'true or false' },
  { label: 'language', type: 'type', info: "An ISO 639 code such as 'eng', or 'unknown'" },
  ...['text', 'number', 'boolean', 'language'].map((t) => ({
    label: `${t}?`,
    type: 'type',
    info: `${t}, or null when the script has none`,
  })),
  {
    label: 'low|mid|high',
    type: 'type',
    detail: 'a choice',
    info: 'One of the options, written with | between them',
  },
];

/** What an array of facts offers after a dot. */
const ARRAY_MEMBERS: ScriptCompletion[] = [
  { label: 'length', type: 'property', detail: 'number' },
  { label: 'find', type: 'method', detail: '(s) => boolean', info: 'The first that matches' },
  { label: 'filter', type: 'method', detail: '(s) => boolean', info: 'Every one that matches' },
  { label: 'some', type: 'method', detail: '(s) => boolean', info: 'Whether any matches' },
  { label: 'every', type: 'method', detail: '(s) => boolean', info: 'Whether all match' },
  { label: 'map', type: 'method', detail: '(s) => value' },
  { label: 'at', type: 'method', detail: '(index)', info: 'at(-1) is the last' },
];

const lineBefore = (text: string, pos: number) =>
  text.slice(text.lastIndexOf('\n', pos - 1) + 1, pos);

/** Whether `pos` is on a header line: no line of code comes before it (parseScriptHeader). */
function inHeader(text: string, pos: number): boolean {
  const start = text.lastIndexOf('\n', pos - 1) + 1;
  for (const line of text.slice(0, start).split('\n')) {
    const t = line.trim();
    if (t !== '' && !t.startsWith('//')) return false;
  }
  return true;
}

function headerCompletions(
  before: string,
  pos: number,
  explicit: boolean,
): ScriptCompletions | null {
  const directive = /^\s*\/\/\s*(@[a-z]*)$/.exec(before);
  if (directive) {
    return { from: pos - (directive[1] ?? '').length, options: DIRECTIVES, validFor: /^@[a-z]*$/ };
  }
  if (explicit && /^\s*\/\/\s*$/.test(before)) {
    return { from: pos, options: DIRECTIVES, validFor: /^@[a-z]*$/ };
  }
  const param = /^\s*\/\/\s*@param\s+\S+\s+([a-z]*)$/.exec(before);
  if (param) return { from: pos - (param[1] ?? '').length, options: PARAM_TYPES, validFor: WORD };
  const value = /^\s*\/\/\s*@value\s+\S+\s+([a-z0-9_|-]*\??)$/.exec(before);
  if (value) {
    return {
      from: pos - (value[1] ?? '').length,
      options: VALUE_TYPES,
      validFor: /^[a-z0-9_|-]*\??$/,
    };
  }
  return null;
}

function factOptions(node: ScriptFactNode): ScriptCompletion[] {
  if (node.items !== undefined) return ARRAY_MEMBERS;
  return Object.entries(node.fields ?? {}).map(([name, f]) => ({
    label: name,
    type: 'property',
    detail: f.type,
    info: f.about,
  }));
}

const PATH_STEP = /\??\.?(?:([A-Za-z_$][\w$]*)|\[(\d+)\])/g;

/** `facts.audio[0].` and `params.`: the member a chain of fields and indexes reaches. */
function memberCompletions(
  before: string,
  pos: number,
  header: ScriptHeader,
): ScriptCompletions | null {
  const m =
    /(?<![\w$.])(facts|params)((?:\??\.[A-Za-z_$][\w$]*|(?:\?\.)?\[\d+\])*)\??\.([A-Za-z_$][\w$]*)?$/.exec(
      before,
    );
  if (!m) return null;
  const [, root, chain = '', typed = ''] = m;
  const from = pos - typed.length;
  if (root === 'params') {
    if (chain !== '') return null;
    return {
      from,
      validFor: WORD,
      options: header.params.map((p) => ({
        label: p.id,
        type: 'property',
        detail: `${p.type} | null`,
        info: `${p.label}: null when it is not set`,
      })),
    };
  }
  const path: Array<string | number> = [];
  for (const step of chain.matchAll(PATH_STEP)) {
    path.push(step[1] ?? Number(step[2]));
  }
  const node = scriptFactAt(path);
  if (node === null) return null;
  const options = factOptions(node);
  return options.length === 0 ? null : { from, options, validFor: WORD };
}

/** A value a template answer starts with, of the value's type. */
function placeholderOf(v: ScriptValue): string {
  if (v.type === 'choice') return `'${v.options[0] ?? ''}'`;
  if (v.type === 'number') return '0';
  if (v.type === 'boolean') return 'false';
  if (v.type === 'language') return "'unknown'";
  return "''";
}

const valuesObject = (header: ScriptHeader) =>
  `{ ${header.values.map((v) => `${v.id}: ${placeholderOf(v)}`).join(', ')} }`;

/** After `return`: the output ids decide may answer with, or the object compute answers with. */
function returnCompletions(
  before: string,
  pos: number,
  header: ScriptHeader,
): ScriptCompletions | null {
  const m = /\breturn\s+([\w$]*)$/.exec(before);
  if (!m) return null;
  const from = pos - (m[1] ?? '').length;
  if (scriptEntry(header) === 'compute') {
    return {
      from,
      validFor: WORD,
      options: [
        {
          label: valuesObject(header),
          type: 'text',
          detail: 'compute’s answer',
          info: 'An object with a key per @value line',
        },
      ],
    };
  }
  const outputs = scriptFileOutputs(header);
  const options: ScriptCompletion[] = outputs.map((o) => ({
    label: `'${o.id}'`,
    type: 'constant',
    detail: 'output',
    info: o.label,
  }));
  const first = outputs[0]?.id ?? 'output';
  options.push({
    label: `{ output: '${first}', reason: '' }`,
    type: 'text',
    detail: 'with a reason',
    info: 'The reason shows in the job’s trace',
  });
  if (header.values.length > 0) {
    options.push({
      label: `{ output: '${first}', values: ${valuesObject(header)} }`,
      type: 'text',
      detail: 'with values',
      info: 'The values go to later steps on their ports',
    });
  }
  return { from, options, validFor: WORD };
}

/**
 * The innermost `{` still open at the end of `text`, ignoring braces in strings only roughly
 * (a brace inside a string literal can mislead it; a wrong guess only offers a key too many).
 */
function openBrace(text: string): number {
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (c === '}') depth++;
    else if (c === '{') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

/** A key of the object decide or compute returns: output, reason and values, or a value's id. */
function answerKeyCompletions(
  text: string,
  pos: number,
  header: ScriptHeader,
): ScriptCompletions | null {
  const upTo = text.slice(0, pos);
  // A key follows the open brace or a comma inside it.
  const key = /[{,]\s*([\w$]*)$/.exec(upTo);
  if (!key) return null;
  const from = pos - (key[1] ?? '').length;
  const brace = openBrace(upTo.slice(0, from));
  if (brace < 0) return null;
  const lead = upTo.slice(0, brace);
  const valueKeys = header.values.map((v) => ({
    label: v.id,
    type: 'property',
    detail: scriptValueTypeText(v),
    info: v.label,
  }));
  if (/\bvalues\s*:\s*$/.test(lead)) {
    return valueKeys.length > 0 ? { from, options: valueKeys, validFor: WORD } : null;
  }
  if (!/\breturn\s*$/.test(lead)) return null;
  if (scriptEntry(header) === 'compute') {
    return valueKeys.length > 0 ? { from, options: valueKeys, validFor: WORD } : null;
  }
  const options: ScriptCompletion[] = [
    { label: 'output', type: 'property', detail: 'string', info: 'The id of an output' },
    { label: 'reason', type: 'property', detail: 'string', info: 'Why; shows in the trace' },
  ];
  if (header.values.length > 0) {
    options.push({ label: 'values', type: 'property', detail: 'object', info: 'By value id' });
  }
  return { from, options, validFor: WORD };
}

/** In a string that answers decide (`return '`, `? 'large' : '`, `output: '`): the output ids. */
function outputIdCompletions(
  before: string,
  pos: number,
  header: ScriptHeader,
): ScriptCompletions | null {
  if (scriptEntry(header) !== 'decide') return null;
  const m = /(['"`])([\w$]*)$/.exec(before);
  if (!m) return null;
  const lead = before.slice(0, m.index).trimEnd();
  if (!/(?:\breturn|\boutput\s*:|[?:=]|\|\||&&)$/.test(lead)) return null;
  const outputs = scriptFileOutputs(header);
  if (outputs.length === 0) return null;
  return {
    from: pos - (m[2] ?? '').length,
    validFor: WORD,
    options: outputs.map((o) => ({
      label: o.id,
      type: 'constant',
      detail: 'output',
      info: o.label,
    })),
  };
}

/**
 * What to suggest at `pos` in the Script node's code `text`, or null for nothing. `explicit` is a
 * request (Ctrl+Space) rather than typing, which also lists the header lines on an empty `//`.
 */
export function scriptCompletions(
  text: string,
  pos: number,
  where: ScriptCompletionWhere,
  explicit = false,
): ScriptCompletions | null {
  const before = lineBefore(text, pos);
  if (where === 'comment') {
    return inHeader(text, pos) ? headerCompletions(before, pos, explicit) : null;
  }
  const header = parseScriptHeader(text);
  if (where === 'string') return outputIdCompletions(before, pos, header);
  return (
    memberCompletions(before, pos, header) ??
    returnCompletions(before, pos, header) ??
    answerKeyCompletions(text, pos, header)
  );
}
