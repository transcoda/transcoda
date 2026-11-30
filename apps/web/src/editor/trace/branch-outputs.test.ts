import { describe, expect, it } from 'vitest';
import {
  OUTPUTS_PATH,
  OUTPUTS_TRACE,
  outputsCatalog,
  outputsGraph,
} from '../../testing/fixtures/plugin-outputs.ts';
import { branchOutputsOf, skippedByBranches, tookOf } from './branch-outputs.ts';
import { buildTraceOverlay, decisions } from './trace-overlay.ts';
import { stopView, walkStops } from './trace-walk.ts';

const graph = outputsGraph();
const node = (id: string) => graph.nodes.find((n) => n.id === id);
const none = new Map();

describe('plugin finish steps with outputs on a trace', () => {
  it('branchOutputsOf: a running plugin finish step with two or more outputs, nothing else', () => {
    expect(branchOutputsOf(node('scan'), outputsCatalog)?.map((p) => p.id)).toEqual([
      'listed',
      'missing',
    ]);
    expect(branchOutputsOf(node('no'), outputsCatalog)).toBeNull();
    expect(branchOutputsOf(node('ro'), outputsCatalog)).toBeNull();
    const bypassed = { ...(node('scan') as NonNullable<ReturnType<typeof node>>), bypassed: true };
    expect(branchOutputsOf(bypassed, outputsCatalog)).toBeNull();
  });

  it('tookOf: the label on its answer only', () => {
    const [planned, answer] = OUTPUTS_TRACE.filter((e) => e.nodeId === 'scan');
    if (!planned || !answer) throw new Error('fixture');
    expect(tookOf(answer, node('scan'), outputsCatalog)).toBe('Not listed');
    expect(tookOf(planned, node('scan'), outputsCatalog)).toBeNull();
  });

  it('skippedByBranches: the steps behind the output it did not take', () => {
    const skipped = skippedByBranches(OUTPUTS_TRACE, graph, none, outputsCatalog, OUTPUTS_PATH);
    expect([...skipped]).toEqual([['#yes', { title: 'Rescan library', output: 'Not listed' }]]);
    // Not answered yet (only its planned entry): nothing is skipped.
    const planned = OUTPUTS_TRACE.filter((e) => e.seq < 7);
    expect(skippedByBranches(planned, graph, none, outputsCatalog, OUTPUTS_PATH).size).toBe(0);
    // Took none: everything behind it.
    const walk = OUTPUTS_PATH.slice(0, 4).map((s) =>
      s.nodeId === 'scan' ? { ...s, port: null } : s,
    );
    expect([
      ...skippedByBranches(OUTPUTS_TRACE, graph, none, outputsCatalog, walk).values(),
    ]).toEqual([
      { title: 'Rescan library', output: null },
      { title: 'Rescan library', output: null },
    ]);
  });

  it('decisions carry the output taken and why a step behind another output did not run', () => {
    const list = decisions(
      OUTPUTS_TRACE,
      graph,
      outputsCatalog,
      none,
      OUTPUTS_PATH,
      new Map(),
      true,
    );
    const of = (nodeId: string) => list.filter((d) => d.nodeId === nodeId);
    expect(of('scan').map((d) => d.took)).toEqual(['Not listed']);
    expect(of('yes').map((d) => d.skippedBy)).toEqual([
      { title: 'Rescan library', output: 'Not listed' },
    ]);
    expect(of('no').map((d) => d.skippedBy)).toEqual([null]);
    // Off the pruned walk because of the output, not a size gate's other branch.
    expect(of('yes').map((d) => d.untaken)).toEqual([false]);
    // Still running: nothing is said to be skipped yet.
    const open = decisions(OUTPUTS_TRACE, graph, outputsCatalog, none, OUTPUTS_PATH, new Map());
    expect(open.every((d) => d.skippedBy === null)).toBe(true);
  });

  it('the canvas lights the output taken and dims the other side; the stepper names the output', () => {
    const overlay = buildTraceOverlay(
      graph,
      { trace: OUTPUTS_TRACE, steps: OUTPUTS_PATH, jobState: 'done', currentNode: null },
      [],
    );
    expect(overlay.nodes.get('scan')).toMatchObject({ status: 'done', port: 'missing' });
    expect(overlay.nodes.get('no')?.status).toBe('done');
    expect(overlay.nodes.get('yes')?.status).toBe('untaken');
    expect(overlay.edges.get('e5')).toMatchObject({ taken: true });
    expect(overlay.edges.get('e4')).toMatchObject({ taken: false, untaken: true });

    const stops = walkStops(OUTPUTS_PATH, graph, none, OUTPUTS_TRACE);
    const at = stops.findIndex((s) => s.ref.nodeId === 'scan');
    const scan = stops[at];
    if (!scan) throw new Error('no stop');
    const view = stopView(
      scan,
      OUTPUTS_PATH,
      OUTPUTS_TRACE,
      graph,
      none,
      outputsCatalog,
      new Map(),
    );
    expect(view).toMatchObject({
      took: 'Not listed',
      reason: 'the library does not list the file',
      to: { title: 'Ask for help' },
      plugin: true,
    });
  });
});
