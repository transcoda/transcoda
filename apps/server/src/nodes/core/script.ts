import { defineNode, type ProbeResult } from '@transcoda/sdk';
import {
  checkScriptValues,
  isPicture,
  type JsonValue,
  parseScriptHeader,
  SCRIPT_ERROR_PORT,
  SCRIPT_FACTS_VERSION,
  SCRIPT_LIMITS,
  SCRIPT_TYPE,
  type ScriptFacts,
  type ScriptStreamFacts,
  scriptEntry,
  scriptFileOutputs,
  scriptParamValue,
} from '@transcoda/shared';
import { z } from 'zod';
import type { CoreTools } from '../core-tools.ts';
import { filePort } from './common.ts';

/** Streams handed to a script; a file with more is cut (each list says so by its length). */
const MAX_FACT_STREAMS = 64;

/** The steps before a Script node, as the walk hands them to core nodes (engine/walk/walk.ts). */
export interface ScriptStepsContext {
  scriptSteps?: () => ScriptFacts['steps'];
}

function streamFacts(probe: ProbeResult): ScriptStreamFacts[] {
  return probe.streams.slice(0, MAX_FACT_STREAMS).map((s) => ({
    index: s.index,
    type: s.type,
    codec: s.codec,
    language: s.language,
    title: s.title,
    default: s.default,
    forced: s.forced,
    picture: isPicture(s, probe.streams),
    dispositions: [...s.dispositions],
    width: s.width,
    height: s.height,
    profile: s.profile,
    pixelFormat: s.pixelFormat,
    bitDepth: s.bitDepth,
    hdr: s.hdr,
    channels: s.channels,
    sampleRate: s.sampleRate,
    bitrateKbps: s.bitrateKbps,
    frameRate: s.frameRate,
    interlaced: s.interlaced === true,
  }));
}

/** The facts a script gets (`ScriptFacts`, version 1): a plain JSON copy, nothing live. */
export function scriptFacts(input: {
  probe: ProbeResult;
  file: { path: string; sizeBytes: number; mtime: string };
  library: { id: string; name: string } | null;
  steps: ScriptFacts['steps'];
  now: number;
}): ScriptFacts {
  const { probe, file } = input;
  const slash = file.path.lastIndexOf('/');
  const name = file.path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const streams = streamFacts(probe);
  return {
    version: SCRIPT_FACTS_VERSION,
    file: {
      path: file.path,
      name,
      extension: dot > 0 ? name.slice(dot + 1).toLowerCase() : '',
      folder: slash > 0 ? file.path.slice(0, slash) : '/',
      sizeBytes: file.sizeBytes,
      modified: file.mtime,
    },
    library: input.library,
    container: probe.formatName || probe.container,
    durationSeconds: probe.durationSeconds,
    bitrateKbps: probe.bitrateKbps,
    streams,
    video: streams.filter((s) => s.type === 'video' && !s.picture),
    audio: streams.filter((s) => s.type === 'audio'),
    subtitles: streams.filter((s) => s.type === 'subtitle'),
    steps: input.steps,
    now: new Date(input.now).toISOString(),
  };
}

/**
 * Script (docs/script-node.md): `decide(facts, params)` picks one of the outputs the code's header
 * declares, and may return the values it declares; a script that declares only values has
 * `compute(facts, params)` return them, and the file leaves by Next. The values are this node's
 * `data:*` outputs: the walk keeps them (`findings.values`) for the later nodes that read them. The
 * code runs in the script sandbox (`ctx.core.runScript`, docs/dev/scripts.md), never in the
 * server. A script that throws, runs out of time or memory, or answers something that is not one
 * of its outputs or does not check against its values' types leaves by Error with the reason;
 * nothing is retried.
 */
export const script = defineNode({
  type: SCRIPT_TYPE,
  version: 1,
  kind: 'condition',
  title: 'Script',
  description:
    'A short JavaScript function that decides which output the file takes, or computes values for later steps, from read-only facts about it.',
  icon: 'code',
  inputs: [filePort],
  // The outputs the header declares come first, its values last (nodeOutputsOf in @transcoda/shared).
  outputs: [{ id: SCRIPT_ERROR_PORT, label: 'Error', type: 'file' }],
  settings: z.object({
    script: z
      .string()
      .max(SCRIPT_LIMITS.maxScriptChars)
      .default('')
      .meta({ description: 'Script', 'x-transcoda': 'script' }),
    params: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .default({})
      .meta({ description: 'Parameters', 'x-transcoda': 'script-params' }),
  }),
  async decide(ctx, settings) {
    const header = parseScriptHeader(settings.script);
    const error = (reason: string, findings: Record<string, JsonValue> = {}) => ({
      port: SCRIPT_ERROR_PORT,
      reason,
      findings,
    });
    if (settings.script.trim() === '') return error('the script is empty');
    if (header.problems.length > 0) return error(`the header: ${header.problems[0]}`);
    const params: Record<string, JsonValue> = {};
    for (const p of header.params) {
      const v = scriptParamValue(p, settings.params[p.id]);
      if (!v.ok) return error(v.message);
      params[p.id] = v.value;
    }
    const core = (ctx as { core?: CoreTools }).core;
    if (!core?.runScript) return error('scripts cannot run here');
    const steps = (ctx as ScriptStepsContext).scriptSteps?.() ?? [];
    const facts = scriptFacts({
      probe: ctx.probe,
      file: ctx.file,
      library: core.library ?? null,
      steps,
      now: ctx.now,
    });
    const entry = scriptEntry(header);
    const r = await core.runScript({ script: settings.script, entry, facts, params });
    const log: JsonValue = r.log;
    if (!r.ok) return error(r.error, { error: r.error, kind: r.kind, log, ms: Math.round(r.ms) });
    const ms = Math.round(r.ms);
    const outputs = scriptFileOutputs(header);
    // A compute script has the one output; `decide` names one of its own.
    const output = entry === 'compute' ? outputs[0] : outputs.find((o) => o.id === r.output);
    if (!output) {
      const ids = header.outputs.map((o) => o.id).join(', ');
      return error(
        `the script returned "${String(r.output).slice(0, 64)}", which is not one of its outputs (${ids})`,
        { log, ms },
      );
    }
    const checked = checkScriptValues(header.values, r.values);
    if (!checked.ok) return error(checked.message, { log, ms });
    const values = checked.values;
    const said = r.reason ?? (entry === 'compute' ? computedText(values) : 'decided');
    return {
      port: output.id,
      reason: `${said} → ${output.label}`,
      findings: {
        output: output.id,
        ...(header.values.length > 0 ? { values } : {}),
        log,
        ms,
      },
    };
  },
});

/** A compute script's reason: "computed language eng, tier high", cut to the reason's length. */
function computedText(values: Record<string, JsonValue>): string {
  const parts = Object.entries(values).map(([id, v]) => `${id} ${JSON.stringify(v)}`);
  return `computed ${parts.join(', ')}`.slice(0, SCRIPT_LIMITS.maxReasonChars);
}
