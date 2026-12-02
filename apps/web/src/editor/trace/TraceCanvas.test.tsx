import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { WorkflowGraph } from '@transcoda/shared';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stylesCss } from '../../styles/testing/css-source.ts';
import { catalogFixture } from '../../testing/fixtures/catalog.ts';
import {
  entry,
  PATH,
  RUNNING_TRACE,
  TRACE,
  traceMain,
  traceSub,
} from '../../testing/fixtures/trace.ts';
import { READABLE_ZOOM } from '../flow/open-viewport.ts';
import { MIN_ZOOM } from '../ui/Canvas.tsx';
import { fitTrace, type NodeRef, refitTrace, TraceCanvas } from './TraceCanvas.tsx';
import type { TraceSource } from './trace-overlay.ts';

afterEach(cleanup);

const card = (id: string, scope: HTMLElement = document.body) =>
  within(scope).getByTestId(`tc-node-${id}`);

function Harness({
  source,
  subgraphs = new Map(),
  names,
  paused,
  progress,
  interactive,
  onSelect = () => {},
}: {
  source: TraceSource;
  subgraphs?: ReadonlyMap<string, WorkflowGraph | null>;
  names?: ReadonlyMap<string, string>;
  paused?: boolean;
  progress?: number | null;
  interactive?: boolean;
  onSelect?(ref: NodeRef | null): void;
}) {
  const [expanded, setExpanded] = useState<string[]>([]);
  return (
    <div style={{ width: 1200, height: 800 }}>
      <TraceCanvas
        graph={traceMain()}
        source={source}
        catalog={catalogFixture}
        selected={null}
        onSelect={onSelect}
        expanded={expanded}
        onExpand={setExpanded}
        subgraphs={subgraphs}
        {...(names && { names })}
        {...(paused !== undefined && { paused })}
        activity="Building"
        {...(progress !== undefined && { progress })}
        {...(interactive !== undefined && { interactive })}
      />
    </div>
  );
}

async function show(props: Parameters<typeof Harness>[0]) {
  const result = render(<Harness {...props} />);
  await act(async () => {});
  return result;
}

describe('TraceCanvas', () => {
  it('has zoom controls and picks a node by default; not when interactive is false', async () => {
    const source: TraceSource = {
      trace: RUNNING_TRACE,
      steps: PATH,
      jobState: 'building',
      currentNode: undefined,
    };
    const onSelect = vi.fn();
    const { container, unmount } = await show({ source, onSelect });
    expect(container.querySelector('.react-flow__controls')).not.toBeNull();
    fireEvent.click(card('vi'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    unmount();

    const still = vi.fn();
    const shown = await show({ source, onSelect: still, interactive: false });
    expect(shown.container.querySelector('.react-flow__controls')).toBeNull();
    fireEvent.click(card('vi'));
    expect(still).not.toHaveBeenCalled();
    // Still drawn as the job page draws a running job.
    expect(card('ca').classList.contains('is-running')).toBe(true);
  });

  it('renders the current node with the running class and done nodes with their reason row; "Yes" is lit on Video is', async () => {
    const onSelect = vi.fn();
    await show({
      source: { trace: RUNNING_TRACE, steps: PATH, jobState: 'building', currentNode: undefined },
      onSelect,
    });
    const ca = card('ca');
    expect(ca.classList.contains('is-running')).toBe(true);
    expect(ca.getAttribute('aria-label')).toMatch(/, running$/);
    expect(within(ca).getByText('Building')).toBeTruthy();
    expect(within(card('vi')).getByText('already HEVC ≤ 8 Mb/s')).toBeTruthy();
    const pass = within(card('vi')).getByText('Yes');
    expect(pass.classList.contains('is-taken')).toBe(true);
    expect(within(card('vi')).getByText('No').classList.contains('is-dimmed')).toBe(true);
    // Read-only: no "+" connect buttons, no toolbar.
    expect(screen.queryByRole('button', { name: /Connect from/ })).toBeNull();
    expect(screen.queryByRole('toolbar')).toBeNull();
    // The else branch is out of reach but the job still runs: not dimmed yet.
    expect(card('ev').classList.contains('is-untaken')).toBe(false);
    fireEvent.click(card('vi'));
    expect(onSelect).toHaveBeenCalledWith({ workflowPath: [], nodeId: 'vi' });
  });

  describe('progress fill (the running node as the bar)', () => {
    const running = {
      trace: RUNNING_TRACE,
      steps: PATH,
      jobState: 'building' as const,
      currentNode: undefined,
    };

    it('fills the running node in proportion to progress, and no other node', async () => {
      await show({ source: running, progress: 42 });
      const fill = card('ca').querySelector<HTMLElement>('.tc-node-fill');
      expect(fill).not.toBeNull();
      expect(card('ca').style.getPropertyValue('--tc-progress')).toBe('42%');
      expect(card('ca').getAttribute('aria-label')).toMatch(/, running 42%$/);
      expect(fill?.getAttribute('aria-hidden')).toBe('true');
      // The inverted copy carries the same words, no handles or buttons.
      expect(fill?.textContent).toContain('Building');
      expect(fill?.querySelector('.react-flow__handle, button')).toBeNull();
      expect(card('vi').querySelector('.tc-node-fill')).toBeNull();
    });

    it('clamps to 0-100', async () => {
      await show({ source: running, progress: 140 });
      expect(card('ca').style.getPropertyValue('--tc-progress')).toBe('100%');
    });

    it('draws no fill without progress (null or none)', async () => {
      await show({ source: running, progress: null });
      expect(card('ca').querySelector('.tc-node-fill')).toBeNull();
      expect(card('ca').getAttribute('aria-label')).toMatch(/, running$/);
      cleanup();
      await show({ source: running });
      expect(card('ca').querySelector('.tc-node-fill')).toBeNull();
    });

    it('draws no fill once the job is final', async () => {
      await show({
        source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined },
        progress: 100,
      });
      expect(document.querySelector('.tc-node-fill')).toBeNull();
    });

    it('css: inverted text on the lime fill (AA via --on-accent), motion only when allowed', () => {
      const css = stylesCss;
      const rule = css.match(/\.tc-node \.tc-node-fill\s*\{([^}]*)\}/)?.[1] ?? '';
      expect(rule).toMatch(/background:\s*var\(--accent\)/);
      expect(rule).toMatch(/color:\s*var\(--on-accent\)/);
      expect(rule).toMatch(/clip-path:\s*inset\(0 calc\(100% - var\(--tc-progress\)\) 0 0\)/);
      expect(rule).not.toMatch(/transition/);
      expect(css).toMatch(
        /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.tc-node \.tc-node-fill\s*\{[^}]*transition:/,
      );
    });

    it('css: a taken or dimmed output keeps the fill ink inside the fill (not lime on lime)', () => {
      const css = stylesCss;
      const fill = css.match(
        /\.tc-node \.tc-node-fill \.tc-port-out\.is-taken,\s*\.tc-node \.tc-node-fill \.tc-port-out\.is-dimmed\s*\{([^}]*)\}/,
      );
      expect(fill?.[1]).toMatch(/color:\s*var\(--on-accent\)/);
      // It must also come after the plain taken rule, so the order never decides against it.
      expect(css.indexOf(fill?.[0] ?? '\u0000')).toBeGreaterThan(
        css.indexOf('.tc-port-out.is-taken {'),
      );
    });
  });

  it('dims untaken nodes and marks taken edges once the job is final', async () => {
    const { container } = await show({
      source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined },
    });
    expect(card('ev').classList.contains('is-untaken')).toBe(true);
    expect(card('ca').classList.contains('is-running')).toBe(false);
    const taken = container.querySelectorAll('.react-flow__edge-path.edge-path');
    const untaken = container.querySelectorAll('.react-flow__edge-path.edge-untaken');
    expect(taken.length).toBe(5);
    expect(untaken.length).toBe(3);
  });

  it('expanding the Run node renders the child canvas with the override tr visible in the reason', async () => {
    await show({
      source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined },
      subgraphs: new Map([['run-a', traceSub()]]),
    });
    // run-b was never entered: only run-a can be opened.
    const open = screen.getByRole('button', { name: 'Expand sub-workflow Run sub-workflow' });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('tc-node-keep')).toBeNull();
    fireEvent.click(open);
    await act(async () => {});
    expect(open.getAttribute('aria-expanded')).toBe('true');
    const child = screen.getByRole('region', { name: 'Inside Run sub-workflow' });
    expect(
      within(card('keep', child)).getByText('kept en, de, tr, original, untagged'),
    ).toBeTruthy();
    fireEvent.click(open);
    await act(async () => {});
    expect(screen.queryByRole('region', { name: 'Inside Run sub-workflow' })).toBeNull();
  });

  it("titles the child canvas with the sub-workflow's name when the Run node has no label", async () => {
    await show({
      source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined },
      subgraphs: new Map([['run-a', traceSub()]]),
      names: new Map([['run-a', 'Language cleanup']]),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Expand sub-workflow Run sub-workflow' }));
    await act(async () => {});
    expect(screen.getByRole('region', { name: 'Inside Language cleanup' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Inside Language cleanup' })).toBeTruthy();
  });

  it('a paused job keeps its node current but still (no moving border) and says paused', async () => {
    await show({
      source: { trace: RUNNING_TRACE, steps: PATH, jobState: 'building', currentNode: undefined },
      paused: true,
    });
    const ca = card('ca');
    expect(ca.classList.contains('is-running')).toBe(true);
    expect(ca.classList.contains('is-paused')).toBe(true);
    expect(ca.getAttribute('aria-label')).toMatch(/, paused$/);
  });

  it('says so when the sub-workflow version cannot be read', async () => {
    await show({
      source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined },
      subgraphs: new Map([['run-a', null]]),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Expand sub-workflow Run sub-workflow' }));
    await act(async () => {});
    expect(screen.getByText('This sub-workflow version can no longer be read.')).toBeTruthy();
  });

  it('shows no React Flow attribution link on the job page', async () => {
    const { container } = await show({
      source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined },
    });
    expect(container.querySelector('.react-flow__attribution')).toBeNull();
  });

  it("badges a node with the job's warning, as the editor badges an issue: word, tooltip, name and a visible line", async () => {
    const message = 'notify https://hooks.example/… failed: fetch failed';
    const { container } = await show({
      source: {
        trace: TRACE,
        steps: PATH,
        jobState: 'done',
        currentNode: undefined,
        nodeProblems: [{ workflowPath: [], nodeId: 'ro-a', severity: 'warning', message }],
      },
    });
    const ro = card('ro-a');
    const badge = ro.querySelector('.tc-badge');
    expect(badge?.textContent).toContain('warning');
    expect(badge?.classList.contains('tone-amber')).toBe(true);
    expect(badge?.getAttribute('title')).toBe(message);
    // Said in words, not by colour: in the card's name, and drawn as a line under its reason.
    expect(ro.getAttribute('aria-label')).toContain(`warning: ${message}`);
    expect(within(ro).getByText(`Warning: ${message}`)).toBeTruthy();
    // Only that node, and a problem is not a broken wire into it.
    expect(card('sg').querySelector('.tc-badge')).toBeNull();
    expect(container.querySelectorAll('.edge-broken')).toHaveLength(0);
  });

  it('words a problem "problem" (a job without node problems badges nothing)', async () => {
    await show({
      source: {
        trace: TRACE,
        steps: PATH,
        jobState: 'done',
        currentNode: undefined,
        nodeProblems: [
          { workflowPath: [], nodeId: 'ro-a', severity: 'problem', message: 'rescan failed' },
        ],
      },
    });
    expect(card('ro-a').querySelector('.tc-badge')?.textContent).toContain('problem');
    expect(within(card('ro-a')).getByText('Problem: rescan failed')).toBeTruthy();
    cleanup();
    // Mixed: the badge shows the worst, and the name says each message's own word.
    await show({
      source: {
        trace: TRACE,
        steps: PATH,
        jobState: 'done',
        currentNode: undefined,
        nodeProblems: [
          { workflowPath: [], nodeId: 'ro-a', severity: 'problem', message: 'rescan failed' },
          { workflowPath: [], nodeId: 'ro-a', severity: 'warning', message: 'notify failed' },
        ],
      },
    });
    expect(card('ro-a').querySelector('.tc-badge')?.textContent).toContain('problem');
    expect(card('ro-a').getAttribute('aria-label')).toContain(
      'problem: rescan failed; warning: notify failed',
    );
    cleanup();
    await show({ source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined } });
    expect(document.querySelectorAll('.tc-badge')).toHaveLength(0);
  });

  it('a node the job failed or was canceled at says so in its name and row', async () => {
    const at = (reason: string, jobState: TraceSource['jobState']) =>
      show({
        source: {
          trace: [...TRACE.slice(0, 9), entry(12, 'ca', 'finish', null, reason)],
          steps: PATH.slice(0, 9),
          jobState,
          currentNode: null,
        },
      });
    await at('failed: encode: ffmpeg was killed', 'failed');
    expect(card('ca').classList.contains('is-failed')).toBe(true);
    expect(card('ca').getAttribute('aria-label')).toMatch(/, failed$/);
    expect(within(card('ca')).getByText('failed: encode: ffmpeg was killed')).toBeTruthy();
    cleanup();
    await at('canceled: the job was canceled during this step', 'cancelled');
    expect(card('ca').classList.contains('is-cancelled')).toBe(true);
    expect(card('ca').getAttribute('aria-label')).toMatch(/, canceled$/);
    expect(card('sg').classList.contains('is-untaken')).toBe(true);
  });

  it('hides the port labels and handles from screen readers (the cards say what each node did)', async () => {
    await show({
      source: { trace: TRACE, steps: PATH, jobState: 'done', currentNode: undefined },
    });
    const labels = [...card('vi').querySelectorAll('.tc-port-in, .tc-port-out')];
    expect(labels.length).toBeGreaterThan(0);
    for (const l of labels) expect(l.getAttribute('aria-hidden')).toBe('true');
    const handles = [...card('vi').querySelectorAll('.tc-handle')];
    expect(handles.length).toBeGreaterThan(0);
    for (const h of handles) expect(h.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('fitTrace', () => {
  const bounds = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

  it('fits the whole width when that is readable: zoom from the pane, height from the graph, nothing cut', () => {
    // 1300 px of content in a 1100 px pane (24 px each side): zoom 1052/1300 ≈ 0.81.
    const wide = fitTrace(bounds(0, 0, 1300, 300), 1100);
    expect(wide.viewport.zoom).toBeCloseTo((1100 - 48) / 1300, 5);
    // The last node's right edge lands inside the pane, with the left pad kept.
    expect(wide.viewport.x).toBeCloseTo(24, 5);
    expect(1300 * wide.viewport.zoom + wide.viewport.x).toBeLessThanOrEqual(1100 - 24 + 1e-6);
    // The graph's height fits with a pad above and room below for the zoom controls.
    expect(wide.viewport.y).toBeCloseTo(24, 5);
    expect(wide.height).toBeGreaterThanOrEqual(300 * wide.viewport.zoom + 24 + 64 - 1e-6);
  });

  it('opens a graph too wide to read whole at the readable zoom, from its left edge (the trigger)', () => {
    const wide = fitTrace(bounds(0, 0, 2000, 300), 1100);
    expect(wide.viewport.zoom).toBe(READABLE_ZOOM);
    expect(wide.viewport.x).toBe(24);
    expect(wide.height).toBeGreaterThanOrEqual(300 * READABLE_ZOOM + 24 + 64 - 1e-6);
  });

  it('never zooms in past 100 %, and centres a graph narrower than the pane', () => {
    const small = fitTrace(bounds(0, 0, 400, 200), 1100);
    expect(small.viewport.zoom).toBe(1);
    expect(small.viewport.x).toBeCloseTo((1100 - 400) / 2, 5);
  });

  it('with a lower floor (a phone, which cannot pan) goes below 40 % before it cuts the last node, down to the floor shown from the left', () => {
    const w = fitTrace(bounds(0, 0, 3000, 300), 1000, 0.2);
    expect(w.viewport.zoom).toBeLessThan(0.4);
    expect(w.viewport.zoom).toBeGreaterThan(0.2);
    const huge = fitTrace(bounds(0, 0, 20000, 300), 1000, 0.2);
    expect(huge.viewport.zoom).toBe(0.2);
    expect(huge.viewport.x).toBe(24);
  });

  it('allows for the content starting away from the origin, and keeps a minimum height', () => {
    const f = fitTrace(bounds(100, -50, 800, 40), 1000);
    expect(100 * f.viewport.zoom + f.viewport.x).toBeCloseTo((1000 - 800 * f.viewport.zoom) / 2, 5);
    expect(f.height).toBeGreaterThanOrEqual(240);
  });

  it('as a picture (`fill`), centres the graph top to bottom in a canvas at least that tall', () => {
    const b = bounds(0, -20, 800, 200);
    const job = fitTrace(b, 1000);
    expect(job.natural).toBe(job.height);
    // No zoom controls: the same pad above and below, so the graph alone needs less height.
    const alone = fitTrace(b, 1000, MIN_ZOOM, undefined, 0);
    expect(alone.viewport.zoom).toBe(job.viewport.zoom);
    expect(alone.height).toBe(alone.natural);
    expect(alone.natural).toBe(200 + 24 + 24);
    expect(alone.viewport.y).toBeCloseTo(24 + 20, 5);
    // In a taller canvas the graph sits in the middle, the same space above and below.
    const tall = fitTrace(b, 1000, MIN_ZOOM, undefined, 420);
    expect(tall.height).toBe(420);
    expect(tall.natural).toBe(alone.natural);
    const top = -20 * tall.viewport.zoom + tall.viewport.y;
    expect(top).toBeCloseTo(420 - (top + 200 * tall.viewport.zoom), 5);
    // Never shorter than the graph needs.
    expect(fitTrace(b, 1000, MIN_ZOOM, undefined, 100).height).toBe(alone.natural);
  });
});

describe('refitTrace (the fit follows the icon tiles the first fit turned the cards into)', () => {
  const bounds = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  // A 14-step chain fitted from its full cards lands at the icon level (below 40 %) ...
  // (A phone's fit: on a desktop the readable floor keeps the full cards.)
  const first = fitTrace(bounds(0, 0, 3600, 900), 1200, 0.1);
  // ... where the 160 px tiles are spread again and reach further down.
  const iconLayout = bounds(0, 0, 3500, 1400);

  it('fits again so the canvas reaches the lowest tile, without zooming in', () => {
    expect(first.viewport.zoom).toBeLessThan(0.4);
    const next = refitTrace(first, first.viewport, iconLayout, 1200, 0.1);
    expect(next).not.toBeNull();
    expect(next?.viewport.zoom).toBe(first.viewport.zoom);
    const zoom = next?.viewport.zoom ?? 0;
    expect(next?.height).toBeGreaterThanOrEqual(1400 * zoom + 24 + 64 - 1e-6);
    expect(next?.height).toBeGreaterThan(first.height);
  });

  it('zooms out further when the new layout is wider, so nothing is cut on the right', () => {
    const next = refitTrace(first, first.viewport, bounds(0, 0, 4000, 900), 1200, 0.1);
    expect(next?.viewport.zoom).toBeCloseTo((1200 - 48) / 4000, 5);
  });

  it('leaves the viewport alone once the viewer has panned or zoomed', () => {
    const panned = { ...first.viewport, x: first.viewport.x - 300 };
    expect(refitTrace(first, panned, iconLayout, 1200, 0.1)).toBeNull();
    const zoomed = { ...first.viewport, zoom: first.viewport.zoom * 1.2 };
    expect(refitTrace(first, zoomed, iconLayout, 1200, 0.1)).toBeNull();
  });

  it('fits afresh, up to 100 %, when the pane got wider than at the last fit', () => {
    // A page opened in a narrow window, then widened: the graph is not held at the narrow zoom.
    const narrow = fitTrace(bounds(0, 0, 1700, 400), 900, 0.1);
    expect(narrow.viewport.zoom).toBeLessThan(0.6);
    const wide = refitTrace(narrow, narrow.viewport, bounds(0, 0, 1700, 400), 1776, 0.1);
    expect(wide?.viewport.zoom).toBe(1);
    expect(wide?.height).toBe(fitTrace(bounds(0, 0, 1700, 400), 1776, 0.1).height);
    // Not once the viewer has zoomed.
    const zoomed = { ...narrow.viewport, zoom: 0.8 };
    expect(refitTrace(narrow, zoomed, bounds(0, 0, 1700, 400), 1776, 0.1)).toBeNull();
  });

  it('ends where it would have without a passing change of width', () => {
    // A phone: the first fit from the full cards, then the narrower icon tiles, held at that zoom.
    const cards = bounds(0, -330, 1650, 750);
    const tiles = bounds(0, -330, 1600, 750);
    const opened = fitTrace(cards, 378, 0.1);
    const settled = refitTrace(opened, opened.viewport, tiles, 378, 0.1) ?? opened;
    expect(settled.viewport.zoom).toBe(opened.viewport.zoom);
    // The pane is narrower for a moment (a full-page screenshot, a scrollbar), then back.
    const brief = refitTrace(settled, settled.viewport, tiles, 363, 0.1) ?? settled;
    const back = refitTrace(brief, brief.viewport, tiles, 378, 0.1) ?? brief;
    expect(back.viewport).toEqual(settled.viewport);
    expect(back.height).toBe(settled.height);
    // The same when the tiles came while the pane was another width.
    const early = fitTrace(cards, 363, 0.1);
    const late = refitTrace(early, early.viewport, tiles, 378, 0.1) ?? early;
    expect(late.viewport).toEqual(settled.viewport);
    expect(late.height).toBe(settled.height);
  });

  it('does nothing when the layout fits as it is (no refit loop)', () => {
    expect(refitTrace(first, first.viewport, bounds(0, 0, 3600, 900), 1200, 0.1)).toBeNull();
  });

  it('keeps a wider layout that moved nothing (held at the floor) for the next fit', () => {
    const floor = fitTrace(bounds(0, 0, 3600, 900), 378, 0.1);
    expect(floor.viewport.zoom).toBe(0.1);
    const wider = refitTrace(floor, floor.viewport, bounds(0, 0, 4000, 900), 378, 0.1);
    expect(wider?.viewport).toEqual(floor.viewport);
    expect(wider?.widest).toBe(4000);
    const wide = wider && refitTrace(wider, wider.viewport, bounds(0, 0, 1600, 900), 1200, 0.1);
    expect(wide?.viewport.zoom).toBeCloseTo((1200 - 48) / 4000, 10);
  });
});
