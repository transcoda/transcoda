import type { JsonValue, ScriptFacts, ScriptRunResult } from '@transcoda/shared';
import { SCRIPT_FACTS_SHAPE, type ScriptFactNode } from '@transcoda/shared/script-facts';
import { describe, expect, it, vi } from 'vitest';
import { probeOf } from '../../engine/testing/builders.ts';
import type { CoreTools, ScriptRunInput } from '../core-tools.ts';
import { script, scriptFacts } from './script.ts';
import { decide, decideCtx, NOW } from './testing.ts';

const CODE = `// @output big Big
// @output small Small
// @param minGb number Minimum (GB)
function decide(facts, params) { return 'big'; }
`;

const probe = probeOf([
  { type: 'video', codec: 'hevc', height: 1080 },
  { type: 'audio', codec: 'aac', language: 'eng' },
  { type: 'video', codec: 'mjpeg', attachedPic: true },
]);

/** A decide context whose core tools run scripts with `answer`. */
function withRunner(answer: (input: ScriptRunInput) => ScriptRunResult) {
  const runScript = vi.fn(async (input: ScriptRunInput) => answer(input));
  const core = { runScript, library: { id: 'l1', name: 'Films' } } as unknown as CoreTools;
  const ctx = {
    ...decideCtx(probe, { path: '/media/films/Otter.Finch.mkv' }),
    core,
    scriptSteps: () => [{ node: 'in', title: 'Library input', output: 'file' }],
  };
  return { ctx, runScript };
}

const ok = (
  output: string | null,
  reason: string | null = null,
  values: Record<string, JsonValue> | null = null,
): ScriptRunResult => ({
  ok: true,
  output,
  reason,
  values,
  log: ['hello'],
  ms: 3.4,
});

const VALUES = `// @output big Big
// @output small Small
// @value language language Original language
// @value tier low|high? Tier
// @value gb number Size (GB)
function decide(facts) { return 'big'; }
`;

const COMPUTE = `// @value language language Original language
function compute(facts) { return { language: 'eng' }; }
`;

describe('core:script', () => {
  it('takes the output the script returns, with the facts and the parameters', async () => {
    const { ctx, runScript } = withRunner(() => ok('big', 'over 4 GB'));
    const r = await decide(script, ctx, { script: CODE, params: { minGb: 4 } });
    expect(r).toEqual({
      port: 'big',
      reason: 'over 4 GB → Big',
      findings: { output: 'big', log: ['hello'], ms: 3 },
    });
    const input = runScript.mock.calls[0]?.[0] as ScriptRunInput;
    expect(input.params).toEqual({ minGb: 4 });
    expect(input.facts).toMatchObject({
      version: 1,
      file: { name: 'Otter.Finch.mkv', extension: 'mkv', folder: '/media/films' },
      library: { id: 'l1', name: 'Films' },
      steps: [{ node: 'in', title: 'Library input', output: 'file' }],
      now: new Date(NOW).toISOString(),
    });
    // The cover picture is a stream, but not a video.
    expect(input.facts.video).toHaveLength(1);
    expect(input.facts.streams).toHaveLength(3);
    expect(input.facts.audio[0]).toMatchObject({ codec: 'aac', language: 'eng' });
    expect(input.entry).toBe('decide');
  });

  it('keeps the values the script returns, checked against the header', async () => {
    const { ctx } = withRunner(() => ok('small', null, { language: 'fra', gb: 2.5 }));
    expect(await decide(script, ctx, { script: VALUES })).toEqual({
      port: 'small',
      reason: 'decided → Small',
      // The nullable tier, left out, is null.
      findings: {
        output: 'small',
        values: { language: 'fra', tier: null, gb: 2.5 },
        log: ['hello'],
        ms: 3,
      },
    });
  });

  it('runs compute for a script with values and no output, and leaves by Next', async () => {
    const { ctx, runScript } = withRunner(() => ok(null, null, { language: 'eng' }));
    expect(await decide(script, ctx, { script: COMPUTE })).toEqual({
      port: 'next',
      reason: 'computed language "eng" → Next',
      findings: { output: 'next', values: { language: 'eng' }, log: ['hello'], ms: 3 },
    });
    expect(runScript).toHaveBeenCalledWith(expect.objectContaining({ entry: 'compute' }));
  });

  it('leaves by Error when a value does not check, naming it', async () => {
    const cases: [Record<string, unknown> | null, string][] = [
      [null, 'value language is missing (declare its type with a trailing ? if it may be)'],
      [
        { language: 'english', gb: 1 },
        'value language must be a language code such as eng, got "english"',
      ],
      [{ language: 'eng', gb: '4' }, 'value gb must be a number, got "4"'],
      [{ language: 'eng', gb: 1, tier: 'mid' }, 'value tier must be one of low, high, got "mid"'],
      [
        { language: 'eng', gb: 1, extra: true },
        'the script returned a value "extra" it does not declare (language, tier, gb)',
      ],
    ];
    for (const [values, reason] of cases) {
      const { ctx } = withRunner(() => ok('big', null, values as never));
      expect(await decide(script, ctx, { script: VALUES }), reason).toEqual({
        port: 'error',
        reason,
        findings: { log: ['hello'], ms: 3 },
      });
    }
  });

  it('leaves by Error for a failure, an unknown output, a bad header or no sandbox', async () => {
    const failed = withRunner(() => ({
      ok: false,
      kind: 'timeout',
      error: 'the script ran out of time (1000 ms)',
      log: [],
      ms: 1000,
    }));
    expect(await decide(script, failed.ctx, { script: CODE })).toMatchObject({
      port: 'error',
      reason: 'the script ran out of time (1000 ms)',
      findings: { kind: 'timeout' },
    });

    const stray = withRunner(() => ok('huge'));
    expect(await decide(script, stray.ctx, { script: CODE })).toMatchObject({
      port: 'error',
      reason: 'the script returned "huge", which is not one of its outputs (big, small)',
    });

    const never = withRunner(() => ok('big'));
    expect(await decide(script, never.ctx, { script: 'function decide() {}' })).toMatchObject({
      port: 'error',
      reason:
        'the header: declare at least one output with // @output <id>, or a value with // @value <id> <type>',
    });
    expect(await decide(script, never.ctx, { script: '  ' })).toMatchObject({
      reason: 'the script is empty',
    });
    expect(
      await decide(script, never.ctx, { script: CODE, params: { minGb: 'four' } }),
    ).toMatchObject({ port: 'error', reason: 'Minimum (GB) must be a number' });
    expect(never.runScript).not.toHaveBeenCalled();

    expect(await decide(script, decideCtx(probe), { script: CODE })).toMatchObject({
      port: 'error',
      reason: 'scripts cannot run here',
    });
  });
});

describe('scriptFacts', () => {
  it('is plain JSON: a copy of the probe and the file, nothing live', () => {
    const facts: ScriptFacts = scriptFacts({
      probe,
      file: { path: 'noext', sizeBytes: 10, mtime: '2026-01-01T00:00:00.000Z' },
      library: null,
      steps: [],
      now: NOW,
    });
    expect(JSON.parse(JSON.stringify(facts))).toEqual(facts);
    expect(facts.file).toMatchObject({ name: 'noext', extension: '', folder: '/' });
  });

  it('has exactly the fields the editor completes (SCRIPT_FACTS_SHAPE)', () => {
    const facts = scriptFacts({
      probe,
      file: { path: '/m/a.mkv', sizeBytes: 10, mtime: '2026-01-01T00:00:00.000Z' },
      library: { id: 'l', name: 'Movies' },
      steps: [{ node: 's', title: 'Script', output: 'big', values: { tier: 'high' } }],
      now: NOW,
    });
    // Every key the server sends is described, and every described key is sent.
    const keysOf = (value: unknown, shape: ScriptFactNode, at: string, out: string[]): void => {
      if (Array.isArray(value)) {
        for (const item of value) if (shape.items) keysOf(item, shape.items, `${at}[]`, out);
        return;
      }
      if (value === null || typeof value !== 'object' || shape.fields === undefined) return;
      const sent = Object.keys(value).sort();
      expect(sent, at).toEqual(Object.keys(shape.fields).sort());
      for (const k of sent) {
        const field = shape.fields[k];
        if (field) keysOf((value as Record<string, unknown>)[k], field, `${at}.${k}`, out);
        out.push(`${at}.${k}`);
      }
    };
    const seen: string[] = [];
    keysOf(facts, SCRIPT_FACTS_SHAPE, 'facts', seen);
    expect(seen).toContain('facts.audio[].language');
    expect(seen).toContain('facts.steps[].values');
  });
});
