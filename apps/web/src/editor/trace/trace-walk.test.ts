import type { WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { catalogFixture } from '../../testing/fixtures/catalog.ts';
import { entry, PATH, TRACE, traceMain, traceSub } from '../../testing/fixtures/trace.ts';
import { stopOf, stopView, walkStops } from './trace-walk.ts';

const catalog = catalogFixture;
const children = new Map<string, WorkflowGraph | null>([['run-a', traceSub()]]);
const names = new Map([['run-a', 'Language cleanup']]);

const ids = (stops: ReturnType<typeof walkStops>) =>
  stops.map((s) => [...s.ref.workflowPath, s.ref.nodeId].join('/'));

describe('walkStops', () => {
  it('lists the walk in order without the sub-workflow Start and End', () => {
    const stops = walkStops(PATH, traceMain(), children, TRACE);
    expect(ids(stops)).toEqual([
      'in',
      'vi',
      'run-a',
      'run-a/keep',
      'run-a/sdt',
      'run-a/rt',
      'ca',
      'sg',
      'ro-a',
    ]);
    expect(stops[3]?.at).toBe(4);
  });

  it('knows Start and End by their trace entries while the sub-workflow is not loaded', () => {
    const stops = walkStops(PATH, traceMain(), new Map(), TRACE);
    expect(ids(stops)).not.toContain('run-a/start');
    expect(ids(stops)).not.toContain('run-a/end');
    expect(stops).toHaveLength(9);
  });
});

describe('stopOf', () => {
  const stops = walkStops(PATH, traceMain(), children, TRACE);
  it('finds the stop of a node, keeping the preferred one when it is that node', () => {
    expect(stopOf(stops, { workflowPath: [], nodeId: 'ca' })).toBe(6);
    expect(stopOf(stops, { workflowPath: ['run-a'], nodeId: 'sdt' }, 4)).toBe(4);
    expect(stopOf(stops, { workflowPath: [], nodeId: 'ca' }, 4)).toBe(6);
    expect(stopOf(stops, { workflowPath: [], nodeId: 'ev' })).toBe(-1);
    expect(stopOf(stops, null)).toBe(-1);
  });
});

describe('stopView', () => {
  const graph = traceMain();
  const stops = walkStops(PATH, graph, children, TRACE);
  const view = (i: number, trace = TRACE, kids = children) => {
    const stop = stops[i];
    if (!stop) throw new Error(`no stop ${i}`);
    return stopView(stop, PATH, trace, graph, kids, catalog, names);
  };

  it('a condition: where the file came from, the output it took, reason, findings and the next node', () => {
    expect(view(1)).toMatchObject({
      title: 'Video is',
      kind: 'condition',
      within: null,
      from: { title: 'Manual input', port: 'File' },
      took: 'Yes',
      reason: 'already HEVC ≤ 8 Mb/s',
      findings: [{ key: 'codec', value: 'hevc' }],
      changes: null,
      to: { title: 'Run sub-workflow' },
      data: [],
    });
  });

  it('the trigger has no input; the last node leads nowhere', () => {
    expect(view(0).from).toBeNull();
    expect(view(8)).toMatchObject({ to: null, from: { title: 'Size gate', port: 'Yes' } });
  });

  it('a Run node leaves by its End, and the node after it came from the Run node', () => {
    expect(view(2)).toMatchObject({ took: 'File', to: { title: 'Cover and attachments' } });
    expect(view(6).from).toEqual({ title: 'Run sub-workflow', port: 'File' });
  });

  it('inside a sub-workflow: the Start and End stand at its ends, and the changes are kept', () => {
    const keep = view(3);
    expect(keep).toMatchObject({
      within: 'Language cleanup',
      from: { title: 'Start of Language cleanup' },
      to: { title: 'Set default track' },
    });
    expect(keep.changes?.dropped).toHaveLength(1);
    expect(view(5).to).toEqual({ title: 'End of Language cleanup' });
  });

  it('the values on data edges into the node, and a data node that was not evaluated', () => {
    const sub = traceSub();
    const withData: WorkflowGraph = {
      ...sub,
      nodes: [...sub.nodes, { id: 'lang', type: 'test:language', position: { x: 0, y: 0 } }],
      edges: [
        ...sub.edges,
        {
          id: 'lang-keep',
          from: { node: 'lang', port: 'language' },
          to: { node: 'keep', port: 'language' },
        },
      ],
    } as WorkflowGraph;
    const kids = new Map([['run-a', withData]]);
    const trace = [
      ...TRACE,
      entry(12, 'lang', 'data', null, 'original language', {
        workflowPath: ['run-a'],
        findings: { language: 'jpn' },
      }),
    ];
    expect(view(3, trace, kids).data).toEqual([
      { input: 'Original language', from: 'lang', value: 'jpn' },
    ]);
    // Without its entry the node is not known to be a data node (its type is not in the catalogue).
    expect(view(3, TRACE, kids).data).toEqual([]);
  });

  it('the latest attempt speaks, and a failure in it wins', () => {
    const trace = [
      ...TRACE,
      entry(12, 'ca', 'build', 'file', 'cover kept again', { attempt: 2 }),
      entry(13, 'ca', 'build', null, 'failed: no cover', { attempt: 2 }),
    ];
    expect(view(6, trace)).toMatchObject({
      reason: 'failed: no cover',
      attempt: 2,
      retried: true,
    });
  });

  it('a step the job stopped before (#331) says why it did not run, and took no output', () => {
    expect(view(8)).toMatchObject({ notRun: null, took: 'File' });
    const trace = [
      ...TRACE,
      entry(12, 'ro-a', 'finish', null, 'not run: the job was canceled first'),
    ];
    expect(view(8, trace)).toMatchObject({
      notRun: 'the job was canceled first',
      took: null,
      reason: 'not run: the job was canceled first',
    });
  });

  it('a node the trace has no entry for says so with null', () => {
    expect(
      view(
        6,
        TRACE.filter((e) => e.nodeId !== 'ca'),
      ).reason,
    ).toBeNull();
  });
});
