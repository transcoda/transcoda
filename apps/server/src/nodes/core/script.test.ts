import type { ScriptFacts, ScriptRunResult } from '@transcoda/shared';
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

const ok = (output: string, reason: string | null = null): ScriptRunResult => ({
  ok: true,
  output,
  reason,
  log: ['hello'],
  ms: 3.4,
});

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
      reason: 'the header: declare at least one output with // @output <id>',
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
});
