// Script nodes through the engine: a real script host decides the branch of a dry run, the trace
// carries the decision and the console lines, and a failing script takes the Error output. A
// script's values reach a later step through its data port.
import type { WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { findJobResult, listTrace } from '../../db/repos/jobs/jobs.ts';
import { bareGraph, edge, node } from '../../workflows/testing.ts';
import { probeOf } from '../testing/builders.ts';
import { fake, file, queue, settled, t, workflow } from './testing.ts';

function scripted(script: string): WorkflowGraph {
  return bareGraph(
    [
      node('in', 'core:input-manual'),
      node('s', 'core:script', { script, params: { minBytes: 500 } }, { label: 'Size check' }),
      node('ev', 'core:encode-video', { codec: 'h264', encoder: 'libx264', skipIf: 'never' }),
      node('r', 'core:render'),
      node('ro', 'core:replace-original'),
    ],
    [
      edge('in', 's'),
      edge('s', 'ev', { from: 'big' }),
      edge('ev', 'r'),
      edge('r', 'ro', { from: 'done' }),
    ],
  );
}

const SIZE = `// @output big Big
// @output small Small
// @param minBytes number Minimum (bytes)
function decide(facts, params) {
  console.log(facts.file.name, facts.file.sizeBytes, facts.video[0].codec);
  return { output: facts.file.sizeBytes >= params.minBytes ? 'big' : 'small', reason: 'checked the size' };
}
`;

const traceOf = (id: string) =>
  listTrace(t.db, id)
    .filter((e) => e.nodeId === 's')
    .map((e) => ({ port: e.port, reason: e.reason, findings: e.findings, src: e.source }));

describe('pipeline: Script node', () => {
  it('a dry run takes the output the script returns and keeps its console lines', async () => {
    const wf = workflow(scripted(SIZE));
    const id = await queue(file(), wf, { dryRun: true });
    await t.deps.engine.start();
    await settled(id);
    const [decided] = traceOf(id);
    expect(decided).toMatchObject({
      port: 'big',
      reason: 'checked the size → Big',
      findings: { output: 'big', log: ['a.mkv 1000 hevc'] },
      // Its code wrote the reason and the log: MCP marks such text as data (job-report.ts).
      src: 'script',
    });
  });

  it('a script that throws takes the Error output with its message', async () => {
    const wf = workflow(scripted(SIZE.replace('console.log(', "throw new Error('no luck'); (")));
    const id = await queue(file(), wf, { dryRun: true });
    await t.deps.engine.start();
    await settled(id);
    expect(traceOf(id)[0]).toMatchObject({
      port: 'error',
      reason: expect.stringContaining('no luck'),
    });
  });
});

describe('pipeline: Script node values', () => {
  // The original language from the second audio track's tag: a rule no core node has.
  const LANGUAGE = `// @value language language Original language
function compute(facts) {
  return { language: facts.audio[1]?.language ?? 'unknown' };
}
`;
  /** in → Script (compute) → Keep languages (English, plus the original) → Render → Replace. */
  function valued(script: string): WorkflowGraph {
    return bareGraph(
      [
        node('in', 'core:input-manual'),
        node('s', 'core:script', { script }),
        node('k', 'core:keep-languages', { languages: ['en'], keepOriginal: true }),
        node('r', 'core:render'),
        node('ro', 'core:replace-original'),
      ],
      [
        edge('in', 's'),
        edge('s', 'k', { from: 'next' }),
        { ...edge('s', 'k', { from: 'language', to: 'language' }), id: 's-k-language' },
        edge('k', 'r'),
        edge('r', 'ro', { from: 'done' }),
      ],
    );
  }
  const source = () =>
    probeOf([
      { type: 'video', codec: 'hevc' },
      { type: 'audio', codec: 'aac', language: 'eng' },
      { type: 'audio', codec: 'aac', language: 'fra' },
      { type: 'audio', codec: 'aac', language: 'ger' },
    ]);
  const entriesOf = (id: string, nodeId: string) =>
    listTrace(t.db, id).filter((e) => e.nodeId === nodeId);

  it('a later step reads the value the script computed (a dry run)', async () => {
    fake.sourceProbe = source();
    const id = await queue(file(), workflow(valued(LANGUAGE)), { dryRun: true });
    await t.deps.engine.start();
    await settled(id);
    expect(entriesOf(id, 's')[0]).toMatchObject({
      port: 'next',
      reason: 'computed language "fra" → Next',
      findings: { output: 'next', values: { language: 'fra' } },
      source: 'script',
    });
    // Keep languages got it on its Original language input, and kept French beside English.
    const keep = entriesOf(id, 'k').find((e) => e.input?.data !== undefined);
    expect(keep?.input?.data).toEqual({ language: 'fra' });
    const kept = findJobResult(t.db, id)
      ?.plan?.streams.filter((s) => s.type === 'audio' && s.action !== 'drop')
      .map((s) => s.language);
    expect(kept).toEqual(['eng', 'fra']);
  });

  it('a value that does not check takes the Error output, and nothing reads it', async () => {
    fake.sourceProbe = source();
    const bad = LANGUAGE.replace("facts.audio[1]?.language ?? 'unknown'", "'French'");
    const id = await queue(file(), workflow(valued(bad)), { dryRun: true });
    await t.deps.engine.start();
    await settled(id);
    expect(entriesOf(id, 's')[0]).toMatchObject({
      port: 'error',
      reason: 'value language must be a language code such as eng, got "French"',
    });
    expect(entriesOf(id, 'k')).toEqual([]);
  });
});
