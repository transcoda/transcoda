// A plugin finish step with outputs (SDK 1.6.0) for the web tests: a rescan step that answers
// Listed or Not listed, notify steps behind each output, and a real run where it took Not listed
// (the engine took the Listed side off the walk).
import type { NodeInfo, WalkStep } from '@transcoda/contract';
import type { NodeInstance, TraceEntry, WorkflowGraph } from '@transcoda/shared';
import { buildCatalog } from '../../hooks/use-catalog.ts';
import { nodesFixture } from './catalog.ts';
import { entry } from './trace.ts';

const plugin = { kind: 'plugin', name: 'example', version: '1.0.0' } as const;
const file = { id: 'file', label: 'File', type: 'file' } as const;

function pluginFinish(type: string, title: string, over: Partial<NodeInfo>): NodeInfo {
  return {
    type,
    version: 1,
    kind: 'finish',
    title,
    description: `${title}.`,
    icon: 'plug',
    inputs: [file],
    outputs: [],
    settingsSchema: {},
    onNodeSettings: [],
    source: plugin,
    availability: { available: true },
    ...over,
  };
}

/** Rescans the library and answers whether it lists the file. */
export const RESCAN = pluginFinish('example:rescan', 'Rescan library', {
  finishPhase: 'library-manager',
  outputs: [
    { id: 'listed', label: 'Listed', type: 'file' },
    { id: 'missing', label: 'Not listed', type: 'file' },
  ],
});
/** A plugin notify step with no outputs. */
export const TELL = pluginFinish('example:tell', 'Send a message', { finishPhase: 'notify' });

export const outputsCatalog = buildCatalog([...nodesFixture, RESCAN, TELL]);

const at = (x: number, y = 0) => ({ x, y });
const n = (id: string, type: string, x: number, y = 0, label?: string): NodeInstance => ({
  id,
  type,
  typeVersion: 1,
  settings: {},
  position: at(x, y),
  ...(label ? { label } : {}),
});

/** in → Render → Replace original → Rescan; Listed → "Refresh"; Not listed → "Ask for help". */
export const outputsGraph = (): WorkflowGraph => ({
  formatVersion: 2,
  kind: 'workflow',
  nodes: [
    n('in', 'core:input-manual', 0),
    n('render', 'core:render', 240),
    n('ro', 'core:replace-original', 480),
    n('scan', 'example:rescan', 720),
    n('yes', 'example:tell', 960, -80, 'Refresh'),
    n('no', 'example:tell', 960, 80, 'Ask for help'),
  ],
  edges: [
    { id: 'e1', from: { node: 'in', port: 'file' }, to: { node: 'render', port: 'file' } },
    { id: 'e2', from: { node: 'render', port: 'done' }, to: { node: 'ro', port: 'file' } },
    { id: 'e3', from: { node: 'ro', port: 'file' }, to: { node: 'scan', port: 'file' } },
    { id: 'e4', from: { node: 'scan', port: 'listed' }, to: { node: 'yes', port: 'file' } },
    { id: 'e5', from: { node: 'scan', port: 'missing' }, to: { node: 'no', port: 'file' } },
  ],
  groups: [],
});

/** The walk of the done run: Rescan left by Not listed, Refresh is off it. */
export const OUTPUTS_PATH: WalkStep[] = [
  { workflowPath: [], nodeId: 'in', port: 'file' },
  { workflowPath: [], nodeId: 'render', port: 'done' },
  { workflowPath: [], nodeId: 'ro', port: 'file' },
  { workflowPath: [], nodeId: 'scan', port: 'missing' },
  { workflowPath: [], nodeId: 'no', port: null },
];

const plug = { source: 'plugin' } as const;
export const OUTPUTS_TRACE: TraceEntry[] = [
  entry(1, 'in', 'pass', 'file', 'start: Manual'),
  entry(2, 'render', 'finish', 'done', 'render the result'),
  entry(3, 'ro', 'finish', 'file', 'replace original'),
  entry(4, 'scan', 'finish', null, 'rescan after the write', plug),
  entry(5, 'yes', 'finish', null, 'send after the write', plug),
  entry(6, 'no', 'finish', null, 'send after the write', plug),
  entry(7, 'scan', 'finish', 'missing', 'the library does not list the file', plug),
  entry(8, 'no', 'finish', null, 'sent', plug),
  // A real run traces Render twice (planned, then done).
  entry(9, 'render', 'finish', 'done', 'render: encoded and verified'),
];

const scanTakes = (port: string) => [[{ workflowPath: [], nodeId: 'scan', port }]];

/** A plan-only dry run's walk: Rescan has not picked, every side is listed with its guard. */
export const DRY_OUTPUTS_PATH: WalkStep[] = [
  { workflowPath: [], nodeId: 'in', port: 'file' },
  { workflowPath: [], nodeId: 'render', port: 'done' },
  { workflowPath: [], nodeId: 'ro', port: 'file' },
  { workflowPath: [], nodeId: 'scan', port: null },
  { workflowPath: [], nodeId: 'yes', port: null, when: scanTakes('listed') },
  { workflowPath: [], nodeId: 'no', port: null, when: scanTakes('missing') },
];

/** The dry run's trace: the plan only, no plugin step answers. */
export const DRY_OUTPUTS_TRACE: TraceEntry[] = OUTPUTS_TRACE.filter((e) => e.seq <= 6);
