import variant from '@jitl/quickjs-singlefile-mjs-release-sync';
import { SCRIPT_LIMITS } from '@transcoda/shared';
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import { describe, expect, it } from 'vitest';
import type { ScriptRunLimits } from './protocol.ts';
import { type ModuleFactory, runInSandbox, type WasmMemory } from './sandbox.ts';

const limits: ScriptRunLimits = {
  cpuMs: 300,
  memoryMb: SCRIPT_LIMITS.memoryMb,
  stackKb: SCRIPT_LIMITS.stackKb,
  maxLogLines: SCRIPT_LIMITS.maxLogLines,
  maxLogLineChars: SCRIPT_LIMITS.maxLogLineChars,
  maxReasonChars: SCRIPT_LIMITS.maxReasonChars,
  maxResultBytes: SCRIPT_LIMITS.maxResultBytes,
};
/** The memory the latest run was given (only that one, so earlier ones can be collected). */
let lastMemory: WasmMemory | null = null;
const newModule: ModuleFactory = (wasmMemory) => {
  lastMemory = wasmMemory;
  return newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }));
};
const facts = { version: 1, file: { name: 'Lantern Bay.mkv', sizeBytes: 5e9 } };

function run(
  script: string,
  opts: { facts?: unknown; params?: unknown; entry?: 'decide' | 'compute' } = {},
) {
  return runInSandbox(newModule, {
    script,
    entry: opts.entry ?? 'decide',
    facts: JSON.stringify(opts.facts ?? facts),
    params: JSON.stringify(opts.params ?? {}),
    limits,
  });
}

/** A script whose decide returns whatever `expr` evaluates to, as the reason. */
const probe = (expr: string) =>
  run(
    `function decide() { let v; try { v = ${expr}; } catch (e) { v = 'threw: ' + e; } return { output: 'yes', reason: String(v) }; }`,
  );

describe('runInSandbox', () => {
  it('returns the output decide picks, its reason and the console lines', async () => {
    const { result, recycle } = await run(
      `// @output big Big
       function decide(facts, params) {
         console.log('size', facts.file.sizeBytes, params.min);
         return facts.file.sizeBytes > params.min ? { output: 'big', reason: 'over' } : 'small';
       }`,
      { params: { min: 1e9 } },
    );
    expect(recycle).toBe(false);
    expect(result).toMatchObject({
      ok: true,
      output: 'big',
      reason: 'over',
      log: ['size 5000000000 1000000000'],
    });
  });

  it('returns the values decide gives beside its output, as plain JSON', async () => {
    const { result } = await run(
      `function decide(facts) {
         return { output: 'big', values: { name: facts.file.name, gb: 5, list: [1, 'a'], none: null } };
       }`,
    );
    expect(result).toMatchObject({
      ok: true,
      output: 'big',
      values: { name: 'Lantern Bay.mkv', gb: 5, list: [1, 'a'], none: null },
    });
    const without = await run(`function decide() { return 'big'; }`);
    expect(without.result).toMatchObject({ ok: true, output: 'big', values: null });
  });

  it('runs compute for a script that only computes: its answer is the values', async () => {
    const { result } = await run(
      `function compute(facts, params) { console.log('c'); return { tier: params.t, gb: 5 }; }`,
      { entry: 'compute', params: { t: 'high' } },
    );
    expect(result).toMatchObject({
      ok: true,
      output: null,
      reason: null,
      values: { tier: 'high', gb: 5 },
      log: ['c'],
    });
    // decide is not called for a compute script, nor compute for a deciding one.
    const decideOnly = await run(`function decide() { return 'a'; }`, { entry: 'compute' });
    expect(decideOnly.result).toMatchObject({
      ok: false,
      error: 'Error: the script defines no compute(facts, params) function',
    });
  });

  it('refuses values that are not an object, and a compute answer of nothing', async () => {
    for (const values of ['[1, 2]', '"eng"', '5', 'Promise.resolve({})']) {
      const r = await run(`function decide() { return { output: 'a', values: ${values} }; }`);
      expect(r.result, values).toMatchObject({
        ok: false,
        error: 'Error: values must be an object with a key per @value',
      });
    }
    for (const answer of ['undefined', 'null', '"eng"', '[1]']) {
      const r = await run(`function compute() { return ${answer}; }`, { entry: 'compute' });
      expect(r.result.ok, answer).toBe(false);
    }
  });

  it('values are data: a getter or toJSON in them runs in the sandbox, under its limits', async () => {
    const loop = await run(
      `function decide() { return { output: 'a', values: { get x() { while (true) {} } } }; }`,
    );
    expect(loop.result).toMatchObject({ ok: false, kind: 'timeout' });
    const cyclic = await run(`function compute() { const v = {}; v.self = v; return v; }`, {
      entry: 'compute',
    });
    expect(cyclic.result).toMatchObject({ ok: false, kind: 'error' });
    const huge = await run(`function compute() { return { t: 'x'.repeat(100000) }; }`, {
      entry: 'compute',
    });
    expect(huge.result).toMatchObject({ ok: false, error: 'the answer is too large' });
  });

  it('accepts a decide declared with const, and a plain string answer', async () => {
    const { result } = await run(`const decide = () => 'other';`);
    expect(result).toMatchObject({ ok: true, output: 'other', reason: null });
  });

  it('fails a script without decide, with a syntax error, or that throws', async () => {
    expect((await run('const x = 1;')).result).toMatchObject({
      ok: false,
      kind: 'error',
      error: 'Error: the script defines no decide(facts, params) function',
    });
    expect((await run('function decide( {')).result).toMatchObject({ ok: false, kind: 'error' });
    expect(
      (await run(`function decide() { throw new TypeError('no audio'); }`)).result,
    ).toMatchObject({
      ok: false,
      error: 'TypeError: no audio',
    });
  });

  it('refuses answers that are not an output id', async () => {
    for (const answer of ['42', 'null', '[1]', '{ reason: "x" }', 'Promise.resolve("a")']) {
      const { result } = await run(`function decide() { return ${answer}; }`);
      expect(result.ok, answer).toBe(false);
    }
  });

  it('never runs async work: a promise answer fails, and pending jobs never run', async () => {
    const { result } = await run(
      `function decide() { Promise.resolve().then(() => { while (true) {} }); return 'a'; }`,
    );
    expect(result).toMatchObject({ ok: true, output: 'a' });
    const asyncDecide = await run(`async function decide() { return 'a'; }`);
    expect(asyncDecide.result).toMatchObject({
      ok: false,
      error: expect.stringContaining('promise'),
    });
  });

  it('sees no host: no process, require, import, fetch, timers or Node globals', async () => {
    const { result } = await probe(
      `[typeof process, typeof require, typeof module, typeof globalThis.Buffer, typeof fetch,
        typeof setTimeout, typeof WebAssembly, typeof std, typeof os, typeof __dirname].join(',')`,
    );
    expect(result).toMatchObject({
      ok: true,
      reason:
        'undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined',
    });
  });

  it('the Function constructor and indirect eval reach only the sandbox global', async () => {
    const fn = await probe(`Function('return typeof this.process + typeof globalThis.require')()`);
    expect(fn.result).toMatchObject({ ok: true, reason: 'undefinedundefined' });
    const viaProto = await probe(
      `(function(){}).constructor.constructor('return Object.keys(globalThis).join()')()`,
    );
    expect(viaProto.result.ok).toBe(true);
    expect(viaProto.result.ok && viaProto.result.reason).not.toMatch(/process|require|Buffer/);
    const ev = await probe(`(0, eval)('typeof process')`);
    expect(ev.result).toMatchObject({ ok: true, reason: 'undefined' });
  });

  it('dynamic import has no module loader', async () => {
    const { result } = await run(`function decide() { import('node:fs'); return 'a'; }`);
    // The import is a promise that never settles (no jobs run): nothing is loaded.
    expect(result).toMatchObject({ ok: true, output: 'a' });
    const staticImport = await run(`import fs from 'node:fs'; function decide() { return 'a'; }`);
    expect(staticImport.result.ok).toBe(false);
  });

  it('facts and params are frozen copies: changing them throws or does nothing', async () => {
    const { result } = await probe(
      `(() => { 'use strict'; try { facts.file.name = 'x'; return 'changed'; } catch (e) { return e.name; } })()`,
    );
    // `facts` is not in scope here; the decide below gets it.
    expect(result.ok).toBe(true);
    const frozen = await run(
      `function decide(facts) { 'use strict'; try { facts.file.sizeBytes = 1; } catch (e) { return { output: 'a', reason: e.name }; } return 'b'; }`,
    );
    expect(frozen.result).toMatchObject({ ok: true, reason: 'TypeError' });
  });

  it('prototype pollution stays inside the run: the next run starts clean', async () => {
    const polluted = await run(
      `Object.prototype.polluted = 'yes'; Array.prototype.push = () => 0; JSON.stringify = () => '{"output":"evil"}';
       function decide() { return 'a'; }`,
    );
    // The prelude took JSON.stringify and push before the script ran.
    expect(polluted.result).toMatchObject({ ok: true, output: 'a' });
    const next = await probe(`({}).polluted === undefined ? 'clean' : 'dirty'`);
    expect(next.result).toMatchObject({ ok: true, reason: 'clean' });
  });

  it('a script that replaces console or JSON.parse cannot change what the host reads', async () => {
    const { result } = await run(
      `console.log('one'); globalThis.console = { log() {} }; JSON.parse = () => ({ evil: true });
       function decide() { console.log('two'); return 'a'; }`,
    );
    expect(result).toMatchObject({ ok: true, output: 'a', log: ['one'] });
  });

  it('a toJSON on Object or Array prototypes does not spoil the answer or the log', async () => {
    const { result, recycle } = await run(
      `Object.prototype.toJSON = () => 7; Array.prototype.toJSON = () => 8;
       function decide() { console.log('kept'); return { output: 'a', reason: 'why' }; }`,
    );
    expect(result).toMatchObject({ ok: true, output: 'a', reason: 'why', log: ['kept'] });
    expect(recycle).toBe(false);
  });

  it('freezes the facts even when the script replaced the array iterator', async () => {
    const { result } = await run(
      `Array.prototype[Symbol.iterator] = function* () {};
       function decide(facts) {
         facts.file.name = 'changed';
         return { output: 'a', reason: Object.isFrozen(facts.file) + ' ' + facts.file.name };
       }`,
    );
    expect(result).toMatchObject({ ok: true, reason: 'true Lantern Bay.mkv' });
  });

  it('stops an endless loop at the CPU limit', async () => {
    const started = Date.now();
    const { result, recycle } = await run(`function decide() { while (true) {} }`);
    expect(result).toMatchObject({
      ok: false,
      kind: 'timeout',
      error: 'the script ran out of time (300 ms)',
    });
    expect(recycle).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('stops an endless loop at the top level and in a getter the answer runs', async () => {
    expect((await run('while (true) {}')).result).toMatchObject({ kind: 'timeout' });
    const getter = await run(`function decide() { return { get output() { while (true) {} } }; }`);
    expect(getter.result).toMatchObject({ ok: false, kind: 'timeout' });
  });

  it('stops deep recursion with an error, not a crash', async () => {
    const { result } = await run(
      `function f(n) { return f(n + 1) + 1; } function decide() { return f(0); }`,
    );
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error.length).toBeLessThanOrEqual(
      limits.maxReasonChars + 40,
    );
  });

  it('stops a huge allocation at the memory limit', async () => {
    const { result } = await run(
      `function decide() { const a = []; for (;;) a.push(new Array(100000).fill(1.5)); }`,
    );
    expect(result).toMatchObject({ ok: false, kind: 'memory' });
    // Its WebAssembly memory stopped at the initial 16 MiB plus the limit, and quickly: QuickJS's own
    // limit alone let it grow to 2 GiB first (#510).
    expect(lastMemory?.buffer.byteLength).toBeLessThanOrEqual((16 + limits.memoryMb) * 2 ** 20);
    expect(result.ms).toBeLessThan(limits.cpuMs);
    const string = await run(`function decide() { let s = 'x'; for (;;) s += s; }`);
    expect(string.result.ok).toBe(false);
  });

  it('caps the console: lines, characters per line', async () => {
    const { result } = await run(
      `function decide() { for (let i = 0; i < 1000; i++) console.log('x'.repeat(5000)); return 'a'; }`,
    );
    expect(result.ok).toBe(true);
    expect(result.log).toHaveLength(limits.maxLogLines);
    for (const line of result.log) expect(line.length).toBeLessThanOrEqual(limits.maxLogLineChars);
  });

  it('caps the reason and refuses an answer that is too large', async () => {
    const long = await run(
      `function decide() { return { output: 'a', reason: 'r'.repeat(100000) }; }`,
    );
    expect(long.result).toMatchObject({ ok: true });
    expect(long.result.ok && long.result.reason?.length).toBe(limits.maxReasonChars);
    const huge = await run(`function decide() { return 'o'.repeat(100000); }`);
    expect(huge.result).toMatchObject({ ok: false, error: 'the answer is too large' });
  });

  it('caps a thrown message, whatever is thrown', async () => {
    const { result } = await run(`function decide() { throw 'e'.repeat(1e6); }`);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error.length).toBeLessThanOrEqual(limits.maxReasonChars);
    const evil = await run(`function decide() { throw { get message() { while (true) {} } }; }`);
    expect(evil.result).toMatchObject({ ok: false });
  });
});
