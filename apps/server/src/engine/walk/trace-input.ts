// What a node got, for its trace entry (`TraceEntry.input`): the file's tracks as they reached it,
// the settings it ran with (defaults and shared values filled in, anything that may be a secret
// hidden) and the values on its data inputs. Bounded, so a trace stays small: each list and value
// is clipped, and what was left out is counted (docs/dev/engine.md, "Trace").
import type { BuildModel } from '@transcoda/sdk';
import {
  type JsonValue,
  MAX_TRACE_INPUT_TRACKS,
  TRACE_HIDDEN,
  type TraceInput,
} from '@transcoda/shared';
import { isHttpUrl } from '../../workflows/webhook-urls.ts';
import { extraInputOf, kept } from '../model/model.ts';

/** The longest string a recorded value keeps; longer ones end in "…". */
const MAX_STRING = 200;
/** The most items a recorded list keeps; a longer one ends with a "… n more" item. */
const MAX_ITEMS = 20;
/** How deep a recorded value goes; deeper objects and lists become "…". */
const MAX_DEPTH = 4;
/** The most bytes (as JSON) one record (settings, data) keeps; keys past it are left out. */
const MAX_RECORD = 4000;

/** A key whose value may be a credential, whatever it holds. */
const SECRET_KEY =
  /passw|secret|token|api[-_]?key|^auth$|^auth[-_]|authoriz|credential|cookie|header/i;

/** A URL may carry a token in its path or query: only its scheme and host are kept. */
function hostOnly(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.host}/…`;
}

/** A value as the trace keeps it: clipped, with URLs shown as their host and secrets hidden. */
function clip(value: JsonValue, depth = 0): JsonValue {
  if (typeof value === 'string') {
    if (isHttpUrl(value)) return hostOnly(value);
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '…';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => clip(v, depth + 1));
    return value.length > MAX_ITEMS ? [...items, `… ${value.length - MAX_ITEMS} more`] : items;
  }
  return clipRecord(value, depth + 1).values;
}

/**
 * A record as the trace keeps it: each value clipped (a secret-looking key's value hidden), keys
 * in order until the record would pass MAX_RECORD bytes; `cut` counts the keys left out.
 */
export function clipRecord(
  record: Readonly<Record<string, JsonValue>>,
  depth = 0,
): { values: Record<string, JsonValue>; cut: number } {
  const values: Record<string, JsonValue> = {};
  const entries = Object.entries(record);
  let size = 2;
  let cut = 0;
  for (const [i, [key, value]] of entries.entries()) {
    const hidden = SECRET_KEY.test(key) && value !== null && value !== '';
    const shown = hidden ? TRACE_HIDDEN : clip(value, depth);
    const bytes = JSON.stringify(key).length + JSON.stringify(shown).length + 2;
    if (size + bytes > MAX_RECORD) {
      cut = entries.length - i;
      break;
    }
    size += bytes;
    values[key] = shown;
  }
  return { values, cut };
}

/** The file's tracks as they reach a node: the kept streams of `model`, in output order. */
export function tracksOf(model: BuildModel): Pick<TraceInput, 'tracks' | 'tracksCut'> {
  const all = kept(model);
  const tracks = all.slice(0, MAX_TRACE_INPUT_TRACKS).map((s) => {
    const file = extraInputOf(model, s)?.label.file;
    return {
      index: s.sourceIndex,
      type: s.type,
      codec: s.codec,
      language: s.language,
      default: s.default,
      forced: s.forced,
      ...(file === undefined ? {} : { file }),
    };
  });
  const cut = all.length - tracks.length;
  return { tracks, ...(cut > 0 ? { tracksCut: cut } : {}) };
}

/**
 * A node's input for its trace entry. `tracks`: the model as it reached the node (none for a data
 * node, which no file passes); `settings`: what the hook got, after parsing; `data`: the values on
 * its data inputs (none when it has no data input).
 */
export function traceInput(o: {
  model?: BuildModel;
  settings?: Record<string, JsonValue> | null;
  data?: Record<string, JsonValue>;
}): TraceInput {
  const input: TraceInput = {};
  if (o.model) Object.assign(input, tracksOf(o.model));
  if (o.settings) {
    const { values, cut } = clipRecord(o.settings);
    input.settings = values;
    if (cut > 0) input.settingsCut = cut;
  }
  if (o.data && Object.keys(o.data).length > 0) {
    const { values, cut } = clipRecord(o.data);
    input.data = values;
    if (cut > 0) input.dataCut = cut;
  }
  return input;
}
