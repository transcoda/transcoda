import type { TraceEntry, WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { catalogFixture } from '../../testing/fixtures/catalog.ts';
import { entry, PATH, TRACE, traceMain, traceSub } from '../../testing/fixtures/trace.ts';
import { dataNodeView, stopView, walkStops } from './trace-walk.ts';

// What a stop shows of the node's recorded input (`TraceEntry.input`, #336).

const catalog = catalogFixture;
const names = new Map([['run-a', 'Language cleanup']]);
const TRACKS = [
  { index: 0, type: 'video' as const, codec: 'hevc', language: null, default: true, forced: false },
  { index: 1, type: 'audio' as const, codec: 'aac', language: 'eng', default: true, forced: false },
];

/** The sub-workflow with a data node feeding Keep languages its original language. */
function withData(): WorkflowGraph {
  const sub = traceSub();
  return {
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
}

const graph = traceMain();
const kids = new Map([['run-a', withData()]]);
const stops = walkStops(PATH, graph, kids, TRACE);
const view = (i: number, trace: TraceEntry[]) => {
  const stop = stops[i];
  if (!stop) throw new Error(`no stop ${i}`);
  return stopView(stop, PATH, trace, graph, kids, catalog, names);
};

/** TRACE with the condition's and Keep languages' entries recording their input. */
function recorded(): TraceEntry[] {
  return [
    ...TRACE.map((e) => {
      if (e.nodeId === 'vi') {
        return { ...e, input: { tracks: TRACKS, tracksCut: 3, settings: { codec: 'hevc' } } };
      }
      if (e.nodeId === 'keep') {
        return {
          ...e,
          input: {
            tracks: TRACKS,
            settings: { languages: ['en', 'de'], keepUntagged: true },
            settingsCut: 2,
            data: { language: 'jpn' },
          },
        };
      }
      return e;
    }),
    entry(12, 'lang', 'data', null, 'original language', {
      workflowPath: ['run-a'],
      findings: { language: 'fra' },
      input: { settings: { fallback: 'und' } },
    }),
  ];
}

describe('stopView: what the node got', () => {
  it('the tracks and settings a node got, with what the trace left out', () => {
    expect(view(1, recorded()).input).toEqual({
      tracks: TRACKS,
      tracksCut: 3,
      settings: [{ key: 'codec', value: 'hevc' }],
      settingsCut: 0,
    });
    expect(view(3, recorded()).input).toMatchObject({
      settings: [
        { key: 'languages', value: '["en","de"]' },
        { key: 'keepUntagged', value: 'true' },
      ],
      settingsCut: 2,
    });
  });

  it('a data input shows the value the node recorded, over the data node’s output', () => {
    expect(view(3, recorded()).data).toEqual([
      { input: 'Original language', from: 'lang', value: 'jpn' },
    ]);
  });

  it('an older trace records no input: null, and data inputs come from the data node', () => {
    const old = recorded().map(({ input: _, ...e }) => e);
    expect(view(1, old).input).toBeNull();
    expect(view(3, old).data).toEqual([{ input: 'Original language', from: 'lang', value: 'fra' }]);
    expect(view(1, old).dataNode).toBe(false);
  });
});

describe('dataNodeView', () => {
  const lang = { workflowPath: ['run-a'], nodeId: 'lang' };

  it('a data node the trace evaluated: its settings, reason and the values it put out', () => {
    expect(dataNodeView(lang, recorded(), graph, kids, catalog, names)).toMatchObject({
      title: 'lang',
      kind: 'data',
      within: 'Language cleanup',
      dataNode: true,
      from: null,
      to: null,
      took: null,
      reason: 'original language',
      findings: [{ key: 'language', value: 'fra' }],
      input: { tracks: null, settings: [{ key: 'fallback', value: 'und' }] },
    });
  });

  it('null for a node that is not a data node, or one never evaluated', () => {
    expect(dataNodeView(lang, TRACE, graph, kids, catalog, names)).toBeNull();
    const keep = { workflowPath: ['run-a'], nodeId: 'keep' };
    expect(dataNodeView(keep, recorded(), graph, kids, catalog, names)).toBeNull();
  });
});
