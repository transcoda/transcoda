// Plugin finish steps with outputs (SDK 1.6.0): the output a step's answer takes decides which
// later steps run, the trace and the job's walk say which it took, and a size gate's No runs its
// branches the same way.
import { defineNode, type FinishRunResult } from '@transcoda/sdk';
import type { Edge } from '@transcoda/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { findJobResult, listTrace } from '../../db/repos/jobs/jobs.ts';
import { filePort } from '../../nodes/core/common.ts';
import type { RegisteredNode } from '../../nodes/registry.ts';
import { edge, mainGraph, node } from '../../workflows/testing.ts';
import { file, queue, replaceNode, runOnce, setup, t, toH264, workflow } from './testing.ts';

const SOURCE = { kind: 'plugin', name: 'example', version: '1.0.0' } as const;

describe('pipeline: plugin finish steps with outputs', () => {
  /** What the rescan step answers; set per test. */
  let answer: FinishRunResult;
  /** The steps that ran, by description. */
  let ran: string[];

  const scan = defineNode({
    type: 'example:scan',
    version: 1,
    kind: 'finish',
    finishPhase: 'library-manager',
    title: 'Rescan',
    description: 'Rescans and says whether the library lists the file.',
    icon: 'bell',
    inputs: [filePort],
    outputs: [
      { id: 'listed', label: 'Listed', type: 'file' },
      { id: 'missing', label: 'Not listed', type: 'file' },
    ],
    settings: z.object({}),
    async finish() {
      return { actions: [{ kind: 'plugin', description: 'scan', required: false }], reason: 'q' };
    },
    async run() {
      ran.push('scan');
      return answer;
    },
  });
  const tell = defineNode({
    type: 'example:tell',
    version: 1,
    kind: 'finish',
    finishPhase: 'notify',
    title: 'Tell',
    description: 'Says something.',
    icon: 'bell',
    inputs: [filePort],
    outputs: [],
    settings: z.object({ say: z.string() }),
    async finish(_ctx, s) {
      return { actions: [{ kind: 'plugin', description: s.say, required: false }], reason: s.say };
    },
    async run(_ctx, s) {
      ran.push(s.say);
      return { ok: true, message: `said ${s.say}` };
    },
  });
  const entries = (): RegisteredNode[] => [
    { def: scan, source: SOURCE },
    { def: tell, source: SOURCE },
  ];

  const from = (id: string, port: string, to: string): Edge => ({
    id: `${id}-${port}-${to}`,
    from: { node: id, port },
    to: { node: to, port: 'file' },
  });
  const say = (id: string) => node(id, 'example:tell', { say: id });

  /** in → encode → Replace → scan; Listed → yes, Not listed → no; `also` beside scan on Replace. */
  const branched = () =>
    workflow(
      mainGraph(
        [
          node('in', 'core:input-manual'),
          toH264(),
          replaceNode(),
          node('scan', 'example:scan'),
          say('yes'),
          say('no'),
          say('also'),
        ],
        [
          edge('in', 'ev'),
          edge('ev', 'ro'),
          edge('ro', 'scan'),
          edge('ro', 'also'),
          from('scan', 'listed', 'yes'),
          from('scan', 'missing', 'no'),
        ],
      ),
    );

  const walkOf = (id: string) =>
    t.deps.engine.jobDetail(id)?.path.map((s) => `${s.nodeId}:${s.port}`) ?? [];
  const scanAnswer = (id: string) =>
    listTrace(t.db, id)
      .filter((e) => e.nodeId === 'scan' && e.source === 'plugin')
      .at(-1);

  beforeEach(async () => {
    ran = [];
    answer = { ok: true, message: 'listed', output: 'listed' };
    await t.deps.engine.stop();
    await setup({ extra: entries() });
  });

  it('runs the steps behind the output it names, not the others; the walk and trace say which', async () => {
    answer = { ok: true, message: 'not in the library', output: 'missing' };
    const id = await queue(file(), branched());
    const job = await runOnce(id);
    expect(job).toMatchObject({ state: 'done', reason: null });
    expect(ran).toEqual(['scan', 'no', 'also']);
    expect(scanAnswer(id)).toMatchObject({ port: 'missing', reason: 'not in the library' });
    expect(walkOf(id)).toEqual([
      'in:file',
      'ev:file',
      'render-1:done',
      'ro:file',
      'scan:missing',
      'no:null',
      'also:null',
    ]);
    // The API's walk carries each step's guard, for the job page (#386).
    const path = t.deps.engine.jobDetail(id)?.path ?? [];
    expect(path.find((s) => s.nodeId === 'no')?.when).toEqual([
      [{ workflowPath: [], nodeId: 'scan', port: 'missing' }],
    ]);
    expect(path.find((s) => s.nodeId === 'also')).not.toHaveProperty('when');
  });

  it('an answer that names no output takes the first one', async () => {
    answer = { ok: true, message: 'rescanned' };
    const id = await queue(file(), branched());
    await runOnce(id);
    expect(ran).toEqual(['scan', 'yes', 'also']);
    expect(scanAnswer(id)?.port).toBe('listed');
    expect(walkOf(id)).toContain('scan:listed');
  });

  it('a failure that names no output takes none: nothing behind it runs, the rest does', async () => {
    answer = { ok: false, message: 'the library is down' };
    const id = await queue(file(), branched());
    const job = await runOnce(id);
    expect(job.state).toBe('done');
    expect(ran).toEqual(['scan', 'also']);
    expect(scanAnswer(id)).toMatchObject({ port: null, reason: 'failed: the library is down' });
    expect(walkOf(id).slice(-2)).toEqual(['scan:null', 'also:null']);
  });

  it('a failure may name an output too', async () => {
    answer = { ok: false, message: 'not found', output: 'missing' };
    const id = await queue(file(), branched());
    await runOnce(id);
    expect(ran).toEqual(['scan', 'no', 'also']);
  });

  it('an output it does not have is a warning on the step, and takes none', async () => {
    answer = { ok: true, message: 'odd', output: 'maybe' };
    const id = await queue(file(), branched());
    await runOnce(id);
    expect(ran).toEqual(['scan', 'also']);
    expect(findJobResult(t.db, id)?.warnings).toEqual([
      'scan: answered with output maybe, which it does not have',
    ]);
    expect(scanAnswer(id)?.port).toBeNull();
  });

  it('behind a size gate’s No, its branches run on the kept original the same way', async () => {
    const wf = workflow(
      mainGraph(
        [
          node('in', 'core:input-manual'),
          toH264(),
          node('sg', 'core:size-gate', { minSavingPercent: 50 }),
          replaceNode(),
          node('scan', 'example:scan'),
          say('yes'),
          say('no'),
        ],
        [
          edge('in', 'ev'),
          edge('ev', 'sg'),
          edge('sg', 'ro', { from: 'pass' }),
          edge('sg', 'scan', { from: 'else' }),
          from('scan', 'listed', 'yes'),
          from('scan', 'missing', 'no'),
        ],
      ),
    );
    answer = { ok: true, message: 'listed' };
    const id = await queue(file(), wf);
    const job = await runOnce(id, 900);
    expect(job.state).toBe('kept_original');
    expect(ran).toEqual(['scan', 'yes']);
    expect(walkOf(id).slice(-3)).toEqual(['sg:else', 'scan:listed', 'yes:null']);
  });
});
