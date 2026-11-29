import type { WalkStep } from '@transcoda/contract';
import type { WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { decisions } from '../../editor/trace/trace-overlay.ts';
import { catalogFixture } from '../../testing/fixtures/catalog.ts';
import { entry } from '../../testing/fixtures/trace.ts';
import { type StepContext, steps } from './steps.ts';

const CANCELED: StepContext = {
  dryRun: false,
  state: 'cancelled',
  probe: null,
  libraryName: 'Movies',
  workflowId: 'w1',
  dependsOnSize: false,
  replacedTo: null,
};

describe('steps: an Approval with steps behind its Waiting', () => {
  it("canceled while an Approval waited (#316): Render and the steps behind Waiting ran, Approved's did not", () => {
    const nodeOf = (id: string, type: string) => ({
      id,
      type,
      typeVersion: 1,
      settings: {},
      position: { x: 0, y: 0 },
    });
    const link = (from: string, to: string, port: string) => ({
      id: `${from}-${to}`,
      from: { node: from, port },
      to: { node: to, port: 'file' },
    });
    const graph: WorkflowGraph = {
      formatVersion: 2,
      kind: 'workflow',
      nodes: [
        nodeOf('rd', 'core:render'),
        nodeOf('ap', 'core:approval'),
        nodeOf('ro', 'core:replace-original'),
        nodeOf('nw', 'core:notify-webhook'),
      ],
      edges: [link('rd', 'ap', 'done'), link('ap', 'ro', 'pass'), link('ap', 'nw', 'waiting')],
      groups: [],
    };
    const trace = [
      entry(0, 'rd', 'finish', 'done', 'Render: encoded and verified'),
      entry(1, 'ap', 'finish', 'pass', 'wait for a person to approve the result (up to 7 days)'),
      entry(2, 'ro', 'finish', 'file', 'replace the original'),
      entry(3, 'nw', 'finish', 'file', 'notify webhook (POST)'),
      entry(4, 'ap', 'finish', 'waiting', 'Approval: waiting for a person, at most 7 days'),
      entry(5, 'ap', 'finish', null, 'canceled: the job was canceled during this step'),
    ];
    const walk: WalkStep[] = [
      { workflowPath: [], nodeId: 'rd', port: 'done' },
      { workflowPath: [], nodeId: 'ap', port: 'waiting' },
      { workflowPath: [], nodeId: 'nw', port: 'file' },
      { workflowPath: [], nodeId: 'ap', port: 'pass' },
      { workflowPath: [], nodeId: 'ro', port: 'file' },
    ];
    const none = new Map();
    const list = steps(decisions(trace, graph, catalogFixture, none, walk, none, true), {
      ...CANCELED,
    });
    expect(list.map((s) => [s.decision.nodeId, s.badge, s.sentence])).toEqual([
      ['rd', null, 'Encoded and verified'],
      ['ap', 'canceled', 'The job was canceled during this step'],
      ['nw', 'finish', 'Sent a POST request to the webhook'],
      ['ro', 'not-run', "Didn't run: the job was canceled first"],
    ]);
  });

  it('canceled while the Waiting steps still sent (#331): a step that never started did not run', () => {
    const nodeOf = (id: string, type: string) => ({
      id,
      type,
      typeVersion: 1,
      settings: {},
      position: { x: 0, y: 0 },
    });
    const link = (from: string, to: string, port: string) => ({
      id: `${from}-${to}`,
      from: { node: from, port },
      to: { node: to, port: 'file' },
    });
    const graph: WorkflowGraph = {
      formatVersion: 2,
      kind: 'workflow',
      nodes: [
        nodeOf('ap', 'core:approval'),
        nodeOf('ro', 'core:replace-original'),
        nodeOf('nw', 'core:notify-webhook'),
        nodeOf('nw2', 'core:notify-webhook'),
      ],
      edges: [link('ap', 'ro', 'pass'), link('ap', 'nw', 'waiting'), link('nw', 'nw2', 'file')],
      groups: [],
    };
    const trace = [
      entry(1, 'ap', 'finish', 'pass', 'wait for a person to approve the result (up to 7 days)'),
      entry(2, 'ro', 'finish', 'file', 'replace the original'),
      entry(3, 'nw', 'finish', 'file', 'notify webhook (POST)'),
      entry(4, 'nw2', 'finish', 'file', 'notify webhook (POST)'),
      entry(5, 'ap', 'finish', 'waiting', 'Approval: waiting for a person, at most 7 days'),
      entry(6, 'nw2', 'finish', null, 'not run: the job was canceled first'),
      entry(7, 'ap', 'finish', null, 'canceled: the job was canceled during this step'),
    ];
    const walk: WalkStep[] = [
      { workflowPath: [], nodeId: 'ap', port: 'waiting' },
      { workflowPath: [], nodeId: 'nw', port: 'file' },
      { workflowPath: [], nodeId: 'nw2', port: 'file' },
      { workflowPath: [], nodeId: 'ap', port: 'pass' },
      { workflowPath: [], nodeId: 'ro', port: 'file' },
    ];
    const none = new Map();
    const items = decisions(trace, graph, catalogFixture, none, walk, none, true);
    expect(steps(items, CANCELED).map((s) => [s.decision.nodeId, s.badge, s.sentence])).toEqual([
      ['ap', 'canceled', 'The job was canceled during this step'],
      ['nw', 'finish', 'Sent a POST request to the webhook'],
      ['nw2', 'not-run', "Didn't run: the job was canceled first"],
      ['ro', 'not-run', "Didn't run: the job was canceled first"],
    ]);
    // A trace from before the engine wrote the not-run entry reads both as sent, as it did.
    const old = items.filter((d) => !d.reason.startsWith('not run:'));
    expect(steps(old, CANCELED).find((s) => s.decision.nodeId === 'nw2')?.sentence).toBe(
      'Sent a POST request to the webhook',
    );
  });
});
