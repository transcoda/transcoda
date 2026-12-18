import type { JsonValue } from '../json.ts';
import { parseScriptValueType, type ScriptValue, scriptValuePortType } from './script-values.ts';

/**
 * The Script node (`core:script`, docs/script-node.md): a short JavaScript function that decides
 * which of the outputs it declares the file leaves by. The code runs in a QuickJS-in-WebAssembly
 * sandbox inside the script host process (docs/dev/scripts.md). The type and the error port id are
 * stored in saved graphs and never change.
 */
export const SCRIPT_TYPE = 'core:script';
/** The output a script that throws, times out, runs out of memory or answers badly leaves by. */
export const SCRIPT_ERROR_PORT = 'error';
/** The one file output of a script that only computes values (its header declares no output). */
export const SCRIPT_NEXT_PORT = 'next';

/** The bounds every run and every script text is held to (docs/script-node.md, "Limits"). */
export const SCRIPT_LIMITS = {
  /** Characters of script text a node may hold. */
  maxScriptChars: 20_000,
  /** CPU time of one run, interrupt included; the script host's own watchdog allows twice that. */
  cpuMs: 1_000,
  /** Memory the QuickJS runtime may allocate in one run. */
  memoryMb: 32,
  /** The QuickJS stack, well below the WebAssembly engine's own. */
  stackKb: 256,
  /** Declared outputs (the error output aside), parameters and values. */
  maxOutputs: 8,
  maxParams: 16,
  maxValues: 8,
  /** `console` lines kept per run, and characters per line. */
  maxLogLines: 20,
  maxLogLineChars: 500,
  /** Characters of the reason a script returns, and of an error message. */
  maxReasonChars: 300,
  /** Bytes of the JSON a script returns (its answer and values, before they are checked). */
  maxResultBytes: 4_096,
} as const;

/** Output and parameter ids: what the script returns and reads, and what saved edges name. */
export const SCRIPT_ID_PATTERN = /^[a-z][a-zA-Z0-9_]{0,31}$/;
const LABEL_MAX = 40;

export const SCRIPT_PARAM_TYPES = ['number', 'text', 'boolean'] as const;
export type ScriptParamType = (typeof SCRIPT_PARAM_TYPES)[number];

export interface ScriptOutput {
  id: string;
  label: string;
}

export interface ScriptParam {
  id: string;
  type: ScriptParamType;
  label: string;
}

export interface ScriptHeader {
  outputs: ScriptOutput[];
  params: ScriptParam[];
  /** The values the script computes for later nodes (`script-values.ts`). */
  values: ScriptValue[];
  /** What is wrong with the header, one sentence each; the node is invalid while any is left. */
  problems: string[];
  /**
   * The line (0-based) each of `problems` is about, in the same order; null for a problem with the
   * header as a whole (no output, too many). The editor marks the line (ScriptCodeEditor).
   */
  problemLines: Array<number | null>;
}

const DIRECTIVE = /^\s*\/\/\s*@([a-z]+)\b(.*)$/;

/**
 * Reads the header: the comment lines (and blank lines) before the script's first line of code.
 *
 * ```js
 * // @output big Big file
 * // @output small Small file
 * // @param minGb number Minimum size (GB)
 * // @value tier low|high Size tier
 * ```
 *
 * `@output <id> [label]` declares an output (the label defaults to the id); `@param <id> <type>
 * [label]` a parameter of type number, text or boolean that the node's settings fill in; `@value
 * <id> <type> [label]` a value the script returns for later nodes. A header with values and no
 * output is a script that only computes: its file leaves by Next. Other comment lines are left
 * alone. Nothing here runs the script.
 */
export function parseScriptHeader(text: string): ScriptHeader {
  const outputs: ScriptOutput[] = [];
  const params: ScriptParam[] = [];
  const values: ScriptValue[] = [];
  const problems: string[] = [];
  const problemLines: Array<number | null> = [];
  const ids = new Set<string>();
  const lines = text.split('\n');
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const problem = (message: string) => {
      problems.push(message);
      problemLines.push(at);
    };
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (!trimmed.startsWith('//')) break;
    const m = DIRECTIVE.exec(line);
    if (m === null) continue;
    const [, directive = '', rest = ''] = m;
    const words = rest.trim().split(/\s+/).filter(Boolean);
    if (directive === 'output') {
      const [id = '', ...label] = words;
      if (!SCRIPT_ID_PATTERN.test(id)) {
        problem(
          `@output needs an id of letters, digits and _ that starts with a letter, got "${id}"`,
        );
        continue;
      }
      if (id === SCRIPT_ERROR_PORT) {
        problem('"error" is the output every script has already; pick another id');
        continue;
      }
      if (ids.has(id)) {
        problem(`"${id}" is declared twice`);
        continue;
      }
      ids.add(id);
      outputs.push({ id, label: (label.join(' ') || id).slice(0, LABEL_MAX) });
    } else if (directive === 'param') {
      const [id = '', type = '', ...label] = words;
      if (!SCRIPT_ID_PATTERN.test(id)) {
        problem(
          `@param needs an id of letters, digits and _ that starts with a letter, got "${id}"`,
        );
        continue;
      }
      if (!(SCRIPT_PARAM_TYPES as readonly string[]).includes(type)) {
        problem(`@param ${id} needs a type: number, text or boolean`);
        continue;
      }
      if (ids.has(id)) {
        problem(`"${id}" is declared twice`);
        continue;
      }
      ids.add(id);
      params.push({
        id,
        type: type as ScriptParamType,
        label: (label.join(' ') || id).slice(0, LABEL_MAX),
      });
    } else if (directive === 'value') {
      const [id = '', type = '', ...label] = words;
      if (!SCRIPT_ID_PATTERN.test(id)) {
        problem(
          `@value needs an id of letters, digits and _ that starts with a letter, got "${id}"`,
        );
        continue;
      }
      if (id === SCRIPT_ERROR_PORT || id === SCRIPT_NEXT_PORT) {
        problem(`"${id}" is the name of a script's own output; pick another id`);
        continue;
      }
      const parsed = parseScriptValueType(type);
      if (typeof parsed === 'string') {
        problem(`@value ${id} ${parsed}`);
        continue;
      }
      if (ids.has(id)) {
        problem(`"${id}" is declared twice`);
        continue;
      }
      ids.add(id);
      values.push({ id, ...parsed, label: (label.join(' ') || id).slice(0, LABEL_MAX) });
    } else {
      problem(`unknown header line @${directive}: use @output, @param or @value`);
    }
  }
  const whole = (message: string) => {
    problems.push(message);
    problemLines.push(null);
  };
  if (outputs.length === 0 && values.length === 0) {
    whole(
      'declare at least one output with // @output <id>, or a value with // @value <id> <type>',
    );
  }
  if (outputs.length > SCRIPT_LIMITS.maxOutputs) {
    whole(`at most ${SCRIPT_LIMITS.maxOutputs} outputs`);
  }
  if (params.length > SCRIPT_LIMITS.maxParams) {
    whole(`at most ${SCRIPT_LIMITS.maxParams} parameters`);
  }
  if (values.length > SCRIPT_LIMITS.maxValues) {
    whole(`at most ${SCRIPT_LIMITS.maxValues} values`);
  }
  return {
    outputs: outputs.slice(0, SCRIPT_LIMITS.maxOutputs),
    params: params.slice(0, SCRIPT_LIMITS.maxParams),
    values: values.slice(0, SCRIPT_LIMITS.maxValues),
    problems,
    problemLines,
  };
}

/**
 * Which function the sandbox calls: `decide(facts, params)` when the header declares outputs,
 * `compute(facts, params)` when it declares only values.
 */
export type ScriptEntry = 'decide' | 'compute';

export function scriptEntry(header: Pick<ScriptHeader, 'outputs' | 'values'>): ScriptEntry {
  return header.outputs.length === 0 && header.values.length > 0 ? 'compute' : 'decide';
}

/**
 * The file outputs a header gives the node: its `@output` lines, or Next for a script that only
 * computes values; none while it declares neither.
 */
export function scriptFileOutputs(
  header: Pick<ScriptHeader, 'outputs' | 'values'>,
): ScriptOutput[] {
  return scriptEntry(header) === 'compute'
    ? [{ id: SCRIPT_NEXT_PORT, label: 'Next' }]
    : header.outputs;
}

function asObject(v: JsonValue | undefined): Record<string, JsonValue> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/** The script text a node's settings hold ('' when none). */
export function scriptTextOf(settings: JsonValue | undefined): string {
  const script = asObject(settings).script;
  return typeof script === 'string' ? script : '';
}

/**
 * A node's output ports: for a Script node, the file outputs its header declares (Next for a
 * script that only computes), then the node's own (Error), then a `data:*` output per value; for
 * any other node type, its own as they are. The engine, validation and the editor all go through
 * this, so a header change redraws the ports and re-checks the edges.
 */
export function nodeOutputsOf<P extends { id: string; label: string; type: string }>(
  type: string,
  outputs: readonly P[],
  settings: JsonValue | undefined,
): P[] {
  if (type !== SCRIPT_TYPE) return [...outputs];
  const header = parseScriptHeader(scriptTextOf(settings));
  const declared = scriptFileOutputs(header).map(
    (o) => ({ id: o.id, label: o.label, type: 'file' }) as P,
  );
  const values = header.values.map(
    (v) => ({ id: v.id, label: v.label, type: scriptValuePortType(v) }) as P,
  );
  return [...declared, ...outputs, ...values];
}

/** The value a parameter's setting holds, checked against its declared type; null when unset. */
export function scriptParamValue(
  param: ScriptParam,
  value: JsonValue | undefined,
): { ok: true; value: string | number | boolean | null } | { ok: false; message: string } {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (param.type === 'number') {
    return typeof value === 'number' && Number.isFinite(value)
      ? { ok: true, value }
      : { ok: false, message: `${param.label} must be a number` };
  }
  if (param.type === 'boolean') {
    return typeof value === 'boolean'
      ? { ok: true, value }
      : { ok: false, message: `${param.label} must be on or off` };
  }
  return typeof value === 'string' && value.length <= 1000
    ? { ok: true, value }
    : { ok: false, message: `${param.label} must be text of at most 1000 characters` };
}

/** What changed in the Script node code between two graphs, by node id. */
export interface ScriptChanges {
  added: string[];
  changed: string[];
  removed: string[];
}

/** Each Script node's code by node id ('' for a node without any). */
export function scriptsOf(graph: {
  nodes: ReadonlyArray<{ id: string; type: string; settings: JsonValue }>;
}): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of graph.nodes) if (n.type === SCRIPT_TYPE) out.set(n.id, scriptTextOf(n.settings));
  return out;
}

/**
 * Script code added, changed or removed from `before` (null: a new workflow) to `after`. Code is
 * compared byte for byte: a save that leaves every script exactly as it was changes nothing here,
 * whatever else it changes. A node that keeps its code under a new id counts as added (and the old
 * id as removed): the gate is on code that appears, wherever it appears.
 */
export function scriptChanges(
  before: { nodes: ReadonlyArray<{ id: string; type: string; settings: JsonValue }> } | null,
  after: { nodes: ReadonlyArray<{ id: string; type: string; settings: JsonValue }> },
): ScriptChanges {
  const was = before === null ? new Map<string, string>() : scriptsOf(before);
  const now = scriptsOf(after);
  const changes: ScriptChanges = { added: [], changed: [], removed: [] };
  for (const [id, text] of now) {
    const old = was.get(id);
    if (old === undefined) {
      if (text !== '') changes.added.push(id);
    } else if (old !== text) {
      if (text === '') changes.removed.push(id);
      else changes.changed.push(id);
    }
  }
  for (const [id, text] of was) if (!now.has(id) && text !== '') changes.removed.push(id);
  return changes;
}

/** Whether `changes` adds or changes code (removing code alone needs no script permission). */
export function writesScript(changes: ScriptChanges): boolean {
  return changes.added.length > 0 || changes.changed.length > 0;
}

/** Why a run did not decide: thrown or bad answer (`error`), out of time, out of memory. */
export const SCRIPT_FAILURE_KINDS = ['error', 'timeout', 'memory'] as const;
export type ScriptFailureKind = (typeof SCRIPT_FAILURE_KINDS)[number];

/**
 * What one run gave: an output id (null from `compute`) and the values the script returned (null
 * when none), both checked by the server against the header; or a failure.
 */
export type ScriptRunResult =
  | {
      ok: true;
      output: string | null;
      reason: string | null;
      values: Record<string, JsonValue> | null;
      log: string[];
      ms: number;
    }
  | { ok: false; kind: ScriptFailureKind; error: string; log: string[]; ms: number };

export const SCRIPT_FACTS_VERSION = 1;

/** A stream as a script sees it (`facts.streams`). */
export interface ScriptStreamFacts {
  index: number;
  type: 'video' | 'audio' | 'subtitle' | 'attachment' | 'data';
  codec: string;
  language: string | null;
  title: string | null;
  default: boolean;
  forced: boolean;
  /** A cover picture rather than a video. */
  picture: boolean;
  dispositions: string[];
  width: number | null;
  height: number | null;
  profile: string | null;
  pixelFormat: string | null;
  bitDepth: number | null;
  hdr: 'none' | 'hdr10' | 'hlg' | 'dolby-vision' | null;
  channels: number | null;
  sampleRate: number | null;
  bitrateKbps: number | null;
  frameRate: number | null;
  interlaced: boolean;
}

/**
 * The read-only facts a script gets as its first argument (`facts`), version 1. A frozen JSON
 * copy: no live object, no path outside this file, no setting or secret. A new field is added
 * under the same version; a field that changes meaning or goes away is a new version, and a
 * script keeps the version it was written for (docs/script-node.md, "Facts").
 */
export interface ScriptFacts {
  version: typeof SCRIPT_FACTS_VERSION;
  file: {
    path: string;
    name: string;
    /** Lower case, without the dot ('mkv'); '' when the name has none. */
    extension: string;
    folder: string;
    sizeBytes: number;
    /** The file's modification time, ISO 8601 UTC. */
    modified: string;
  };
  /** The library the file is in; null for a file outside any (a dry run on a picked file). */
  library: { id: string; name: string } | null;
  container: string;
  durationSeconds: number;
  bitrateKbps: number | null;
  streams: ScriptStreamFacts[];
  /** `streams` by type, in file order; `video` holds no cover pictures. */
  video: ScriptStreamFacts[];
  audio: ScriptStreamFacts[];
  subtitles: ScriptStreamFacts[];
  /**
   * The steps this file passed on its way here, oldest first: each node and the output it took,
   * and for a Script node with values, the values it returned (checked against its header).
   */
  steps: Array<{
    node: string;
    title: string;
    output: string | null;
    values?: Record<string, JsonValue>;
  }>;
  /** When the run started, ISO 8601 UTC. */
  now: string;
}

/** One field of the facts reference the editor shows and the docs list. */
export interface ScriptFactField {
  path: string;
  type: string;
  about: string;
}

/** The facts reference, in the order the editor shows it (docs/script-node.md lists the same). */
export const SCRIPT_FACT_FIELDS: readonly ScriptFactField[] = [
  { path: 'facts.version', type: 'number', about: 'The facts version (1)' },
  { path: 'facts.file.path', type: 'string', about: 'The full path' },
  { path: 'facts.file.name', type: 'string', about: 'The file name with its extension' },
  { path: 'facts.file.extension', type: 'string', about: "Lower case, no dot: 'mkv'" },
  { path: 'facts.file.folder', type: 'string', about: 'The folder the file is in' },
  { path: 'facts.file.sizeBytes', type: 'number', about: 'Size in bytes' },
  { path: 'facts.file.modified', type: 'string', about: 'Modification time, ISO 8601 UTC' },
  { path: 'facts.library', type: 'object | null', about: '{ id, name } of the library' },
  {
    path: 'facts.container',
    type: 'string',
    about: "The container ffprobe names: 'matroska,webm'",
  },
  { path: 'facts.durationSeconds', type: 'number', about: 'Duration in seconds' },
  { path: 'facts.bitrateKbps', type: 'number | null', about: 'Overall bitrate' },
  { path: 'facts.streams', type: 'Stream[]', about: 'Every stream, in file order' },
  { path: 'facts.video', type: 'Stream[]', about: 'Video streams, cover pictures left out' },
  { path: 'facts.audio', type: 'Stream[]', about: 'Audio streams' },
  { path: 'facts.subtitles', type: 'Stream[]', about: 'Subtitle streams' },
  {
    path: 'facts.steps',
    type: 'Step[]',
    about: "{ node, title, output } of each step before this one; a Script step's values too",
  },
  { path: 'facts.now', type: 'string', about: 'When the run started, ISO 8601 UTC' },
  {
    path: 'Stream',
    type: 'object',
    about:
      'index, type, codec, language (ISO 639-2), title, default, forced, picture, dispositions, width, height, profile, pixelFormat, bitDepth, hdr, channels, sampleRate, bitrateKbps, frameRate, interlaced',
  },
  { path: 'params', type: 'object', about: 'The values of the @param lines, null when unset' },
];

/** The text "Start from the value example" puts in: a script that only computes a value. */
export const SCRIPT_VALUE_TEMPLATE = `// @value language language Original language
// @param fallback text Language when no track is tagged

// facts: the file, its streams and the steps before this one (read only).
// Return an object with a key per @value line; later steps read them on the value ports.
function compute(facts, params) {
  const tagged = facts.audio.find((s) => s.default && s.language) ?? facts.audio.find((s) => s.language);
  return { language: tagged?.language ?? params.fallback ?? 'unknown' };
}
`;

/** The text a new Script node starts with: a header, and a decide function that uses it. */
export const SCRIPT_TEMPLATE = `// @output large Large
// @output other Other
// @param minGb number Minimum size (GB)

// facts: the file, its streams and the steps before this one (read only).
// params: the values set on this node. Return the id of an output.
function decide(facts, params) {
  const gb = facts.file.sizeBytes / 1e9;
  const min = params.minGb ?? 4;
  console.log(\`\${gb.toFixed(1)} GB, minimum \${min} GB\`);
  return gb >= min ? 'large' : 'other';
}
`;
