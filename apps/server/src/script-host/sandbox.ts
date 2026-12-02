// The inner layer of the Script node's sandbox (docs/dev/scripts.md): one run of a script in a
// QuickJS runtime compiled to WebAssembly. A fresh WebAssembly module per run, so no memory,
// global or prototype a run changed is there for the next one, and nothing is ever freed by hand
// (QuickJS asserts on a runtime that ended in an error: the module is dropped whole instead).
//
// No host function is handed to the script. `console` is plain JavaScript inside the sandbox that
// fills a private, capped list; `facts` and `params` go in as JSON text and are parsed and frozen
// inside. What comes out (an output id, a reason, values) is read through handles taken before the
// script ran, as JSON text of bounded length, and checked again by the server.

import type { JsonValue, ScriptEntry, ScriptFailureKind, ScriptRunResult } from '@transcoda/shared';
import type { QuickJSContext, QuickJSHandle, QuickJSWASMModule } from 'quickjs-emscripten-core';
import type { ScriptRunLimits } from './protocol.ts';

/** A `WebAssembly.Memory`, as far as this code uses one (the server's TypeScript lib has no WebAssembly). */
export interface WasmMemory {
  readonly buffer: ArrayBuffer;
}

const WasmMemoryOf = (
  globalThis as unknown as {
    WebAssembly: { Memory: new (d: { initial: number; maximum: number }) => WasmMemory };
  }
).WebAssembly.Memory;

/** Makes a fresh WebAssembly instance of QuickJS (one per run) on the memory it is given. */
export type ModuleFactory = (wasmMemory: WasmMemory) => Promise<QuickJSWASMModule>;

/** The build's initial WebAssembly memory (Emscripten's INITIAL_MEMORY: data, C stack, first heap). */
const BASE_MEMORY_MB = 16;
const PAGES_PER_MB = 16;

/**
 * The WebAssembly memory of one run: the build's initial 16 MiB, growing by at most `memoryMb`.
 * This is what holds a run to its memory limit. QuickJS's own limit (`setMemoryLimit`) counts
 * `malloc_usable_size` per allocation, which Emscripten does not have, so it adds only the fixed
 * overhead and never stops a script; without a maximum here the memory grows to 2 GiB (#510).
 */
export function runMemory(memoryMb: number): WasmMemory {
  return new WasmMemoryOf({
    initial: BASE_MEMORY_MB * PAGES_PER_MB,
    maximum: (BASE_MEMORY_MB + memoryMb) * PAGES_PER_MB,
  });
}

export interface SandboxRun {
  script: string;
  /** `decide` picks an output (and may return values); `compute` returns only values. */
  entry: ScriptEntry;
  facts: string;
  params: string;
  limits: ScriptRunLimits;
  /** The clock for the CPU deadline (tests). */
  now?: () => number;
}

/** A run's answer, and whether the host should be replaced (its engine itself failed). */
export interface SandboxAnswer {
  result: ScriptRunResult;
  recycle: boolean;
}

/** Extra time the sandbox's own bookkeeping (reading the log, the answer) may take after a run. */
const READ_BACK_MS = 100;
/** Time the sandbox's own prelude may take before the script starts; the script's clock starts after it. */
const SETUP_MS = 1_000;

// Evaluated before the script, in the same context. Everything it needs is taken from the
// built-ins now, so a script that replaces JSON, Object.freeze or String.prototype.slice afterwards
// changes only its own copy of them. It returns the three functions the host keeps handles to.
const PRELUDE = `(() => {
  'use strict';
  const parse = JSON.parse, stringify = JSON.stringify, freeze = Object.freeze;
  const isArray = Array.isArray, keys = Object.keys, toStr = String, create = Object.create;
  const Err = Error;
  const slice = Function.prototype.call.bind(String.prototype.slice);
  const push = Function.prototype.call.bind(Array.prototype.push);
  const MAX_LINES = __MAX_LINES__, MAX_CHARS = __MAX_CHARS__, MAX_REASON = __MAX_REASON__;
  const lines = [];
  // Index loops, not for-of: a script may have replaced Array.prototype[Symbol.iterator].
  const deepFreeze = (v) => {
    if (v !== null && typeof v === 'object') {
      const ks = keys(v);
      for (let i = 0; i < ks.length; i++) deepFreeze(v[ks[i]]);
      freeze(v);
    }
    return v;
  };
  // The answer as JSON from a null-prototype object, so a toJSON the script put on
  // Object.prototype or Array.prototype can't change it. Values are the script's own object: what
  // it serialises to is checked by the server like anything else the script returns.
  const answerJson = (output, reason, values) => {
    const o = create(null);
    o.output = output;
    o.reason = reason;
    o.values = values;
    return stringify(o);
  };
  const plainValues = (v, what) => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'object' || isArray(v) || typeof v.then === 'function') {
      throw new Err(what + ' must be an object with a key per @value');
    }
    return v;
  };
  const text = (v) => {
    try {
      if (typeof v === 'string') return v;
      if (v !== null && typeof v === 'object' && typeof v.message === 'string') {
        return (typeof v.name === 'string' && v.name !== '' ? v.name + ': ' : '') + v.message;
      }
      return toStr(v);
    } catch (e) {
      return '(unprintable)';
    }
  };
  const log = (...args) => {
    if (lines.length >= MAX_LINES) return;
    let line = '';
    for (let i = 0; i < args.length && line.length < MAX_CHARS; i++) {
      line += (i > 0 ? ' ' : '') + slice(text(args[i]), 0, MAX_CHARS);
    }
    push(lines, slice(line, 0, MAX_CHARS));
  };
  globalThis.console = freeze({ log, info: log, warn: log, error: log, debug: log });
  const run = (factsJson, paramsJson, entry) => {
    const facts = deepFreeze(parse(factsJson));
    const params = deepFreeze(parse(paramsJson));
    if (entry === 'compute') {
      if (typeof compute !== 'function') {
        throw new Err('the script defines no compute(facts, params) function');
      }
      const values = compute(facts, params);
      if (values === undefined || values === null) {
        throw new Err('compute returned nothing: it must return an object with a key per @value');
      }
      return answerJson(null, null, plainValues(values, 'the answer of compute'));
    }
    if (typeof decide !== 'function') {
      throw new Err('the script defines no decide(facts, params) function');
    }
    const answer = decide(facts, params);
    if (answer !== null && typeof answer === 'object' && typeof answer.then === 'function') {
      throw new Err('decide returned a promise: it must return an output id');
    }
    if (typeof answer === 'string') return answerJson(answer, null, null);
    if (answer !== null && typeof answer === 'object' && !isArray(answer)) {
      const output = answer.output, reason = answer.reason;
      if (typeof output !== 'string') throw new Err('decide returned an object without output');
      if (reason !== undefined && reason !== null && typeof reason !== 'string') {
        throw new Err('decide returned a reason that is not text');
      }
      const values = plainValues(answer.values, 'values');
      return answerJson(output, reason == null ? null : slice(reason, 0, MAX_REASON), values);
    }
    throw new Err('decide must return an output id, got ' + (answer === null ? 'null' : typeof answer));
  };
  const takeLog = () => {
    let out = '[';
    for (let i = 0; i < lines.length; i++) out += (i > 0 ? ',' : '') + stringify(lines[i]);
    return out + ']';
  };
  const describe = (e) => slice(text(e), 0, MAX_REASON);
  return { run, takeLog, describe };
})()`;

function prelude(limits: ScriptRunLimits): string {
  return PRELUDE.replace('__MAX_LINES__', String(limits.maxLogLines))
    .replace('__MAX_CHARS__', String(limits.maxLogLineChars))
    .replace('__MAX_REASON__', String(limits.maxReasonChars));
}

interface Answer {
  output: string | null;
  reason?: unknown;
  values: Record<string, JsonValue> | null;
}

const isRecord = (v: unknown): v is Record<string, JsonValue> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The prelude's answer JSON, or null when it is not `{ output, reason?, values }`: the output an
 * id (`decide`) or null (`compute`), the values an object or null.
 */
function readAnswer(json: string, entry: ScriptEntry): Answer | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { output, reason, values } = parsed;
  const outputOk = entry === 'compute' ? output === null : typeof output === 'string';
  if (!outputOk || !(values === null || values === undefined || isRecord(values))) return null;
  return { output: output as string | null, reason, values: values ?? null };
}

/** A string handle's text when it is a string of at most `max` characters, else null. */
function boundedString(ctx: QuickJSContext, h: QuickJSHandle, max: number): string | null {
  if (ctx.typeof(h) !== 'string') return null;
  const length = ctx.getNumber(ctx.getProp(h, 'length'));
  if (!(length <= max)) return null;
  return ctx.getString(h);
}

function errorKind(message: string): ScriptFailureKind {
  if (/\binterrupted\b/.test(message)) return 'timeout';
  if (/out of memory/i.test(message)) return 'memory';
  return 'error';
}

function failureText(kind: ScriptFailureKind, message: string, cpuMs: number): string {
  if (kind === 'timeout') return `the script ran out of time (${cpuMs} ms)`;
  if (kind === 'memory') return 'the script ran out of memory';
  return message;
}

/**
 * Runs `decide(facts, params)` (or `compute`, by `run.entry`) of `script` once. Never throws: a
 * failure of the script is a failed result; a failure of the engine itself (the WebAssembly
 * instance aborted) is one too, with `recycle` set.
 */
export async function runInSandbox(
  newModule: ModuleFactory,
  run: SandboxRun,
): Promise<SandboxAnswer> {
  const now = run.now ?? Date.now;
  const started = now();
  const ms = () => Math.max(0, now() - started);
  const { limits } = run;
  let log: string[] = [];
  try {
    const module = await newModule(runMemory(limits.memoryMb));
    const runtime = module.newRuntime();
    // Still refuses any single allocation past the limit; runMemory caps the total.
    runtime.setMemoryLimit(limits.memoryMb * 1024 * 1024);
    runtime.setMaxStackSize(limits.stackKb * 1024);
    let deadline = now() + SETUP_MS;
    // Whether the script itself ran into its CPU deadline: that is a timeout whatever message
    // the interrupted error carries (describing it may itself be cut short on a busy machine).
    let inScript = false;
    let timedOut = false;
    runtime.setInterruptHandler(() => {
      if (now() <= deadline) return false;
      if (inScript) timedOut = true;
      return true;
    });
    const ctx = runtime.newContext();
    const helpers = ctx.evalCode(prelude(limits), 'prelude.js');
    if (helpers.error) throw new Error('the sandbox prelude failed');
    const fns = helpers.value;
    const runFn = ctx.getProp(fns, 'run');
    const takeLog = ctx.getProp(fns, 'takeLog');
    const describe = ctx.getProp(fns, 'describe');

    const readLog = (): string[] => {
      deadline = now() + READ_BACK_MS;
      const r = ctx.callFunction(takeLog, ctx.undefined);
      if (r.error) return [];
      const maxChars = (limits.maxLogLineChars + 2) * 6 * (limits.maxLogLines + 1);
      const json = boundedString(ctx, r.value, maxChars);
      if (json === null) return [];
      const parsed: unknown = JSON.parse(json);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((l): l is string => typeof l === 'string')
        .slice(0, limits.maxLogLines)
        .map((l) => l.slice(0, limits.maxLogLineChars));
    };
    const failed = (error: QuickJSHandle): SandboxAnswer => {
      inScript = false;
      deadline = now() + READ_BACK_MS;
      const d = ctx.callFunction(describe, ctx.undefined, error);
      const message =
        (d.error ? null : boundedString(ctx, d.value, limits.maxReasonChars)) ??
        'the script failed';
      const kind = timedOut ? 'timeout' : errorKind(message);
      log = readLog();
      return {
        result: { ok: false, kind, error: failureText(kind, message, limits.cpuMs), log, ms: ms() },
        recycle: false,
      };
    };

    deadline = now() + limits.cpuMs;
    inScript = true;
    const evaluated = ctx.evalCode(run.script, 'script.js');
    if (evaluated.error) return failed(evaluated.error);
    const answer = ctx.callFunction(
      runFn,
      ctx.undefined,
      ctx.newString(run.facts),
      ctx.newString(run.params),
      ctx.newString(run.entry),
    );
    if (answer.error) return failed(answer.error);
    inScript = false;
    // The answer is JSON our prelude built; a script that tampered with it only spoils its own run.
    const json = boundedString(ctx, answer.value, limits.maxResultBytes);
    log = readLog();
    if (json === null) {
      return {
        result: { ok: false, kind: 'error', error: 'the answer is too large', log, ms: ms() },
        recycle: false,
      };
    }
    const parsed = readAnswer(json, run.entry);
    if (parsed === null) {
      // The script spoiled its own answer: its error, not the engine's.
      const error = `${run.entry} returned an answer that could not be read`;
      return { result: { ok: false, kind: 'error', error, log, ms: ms() }, recycle: false };
    }
    const reason =
      typeof parsed.reason === 'string' ? parsed.reason.slice(0, limits.maxReasonChars) : null;
    const { output, values } = parsed;
    return { result: { ok: true, output, reason, values, log, ms: ms() }, recycle: false };
  } catch (e) {
    // The WebAssembly instance itself failed (an abort, the engine's own stack): the instance is
    // dropped with this run, and the host is replaced to be sure.
    const message = e instanceof Error ? e.message : String(e);
    const memory = /out of memory|out of bounds memory|cannot enlarge memory/i.test(message);
    const kind: ScriptFailureKind = memory ? 'memory' : 'error';
    const error = memory
      ? 'the script ran out of memory'
      : /call stack/i.test(message)
        ? 'the script went too deep (stack overflow)'
        : 'the script sandbox failed';
    return { result: { ok: false, kind, error, log, ms: ms() }, recycle: true };
  }
}
