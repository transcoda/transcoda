// Script nodes through the engine: a real script host decides the branch of a dry run, the trace
// carries the decision and the console lines, and a failing script takes the Error output.
import type { WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { listTrace } from '../../db/repos/jobs/jobs.ts';
import { bareGraph, edge, node } from '../../workflows/testing.ts';
import { file, queue, settled, t, workflow } from './testing.ts';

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
