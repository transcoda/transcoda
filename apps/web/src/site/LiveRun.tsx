import { type KeyboardEvent, useCallback, useMemo, useRef, useState } from 'react';
import type { NodeRef } from '../editor/trace/TraceCanvas.tsx';
import { TraceCanvas } from '../editor/trace/TraceCanvas.tsx';
import { buildCatalog } from '../hooks/use-catalog.ts';
import { LibrariesProvided } from '../hooks/use-libraries.ts';
import { EXAMPLES, LIBRARIES } from './examples.ts';
import nodes from './nodes.json';
import { siteGraph } from './replay.ts';
import { useCountUp, useReplay } from './use-replay.ts';

const NO_SUBGRAPHS: ReadonlyMap<string, null> = new Map();
const NO_CHAIN: string[] = [];
const ignore = (_: NodeRef | null | string[]) => {};

const tabId = (id: string) => `site-tab-${id}`;
const PANEL = 'site-example';

/** The ring around the selected tab's dot: a circle of this radius, drawn as far as `through`. */
const RING_R = 7;
const RING_LENGTH = 2 * Math.PI * RING_R;

/**
 * The tab's mark: a dot, lime with a ring that fills as its example plays when selected. The ring
 * eases to where the current frame ends over the frame's own time, so it fills steadily.
 */
function TabDot({ through, ms }: { through: number | null; ms: number }) {
  return (
    <svg className="site-tab-dot" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
      <circle className="site-tab-track" cx="9" cy="9" r={RING_R} />
      {through !== null && (
        <circle
          className="site-tab-ring"
          cx="9"
          cy="9"
          r={RING_R}
          strokeDasharray={RING_LENGTH}
          style={{
            strokeDashoffset: RING_LENGTH * (1 - through),
            transitionDuration: `${ms}ms`,
          }}
        />
      )}
      <circle className="site-tab-core" cx="9" cy="9" r="3" />
    </svg>
  );
}

/**
 * The height the tallest example's graph has needed so far: every example's canvas is that tall,
 * with its graph centred in it, so the page below does not jump as the examples change and the
 * canvas's dot grid fills the panel. Each example counts with the greatest height its graph has
 * needed (`onNatural`; a graph shrinks when a new file starts), not the canvas's own, which is at
 * least the tallest already. The heights are for one page width: a new width starts them afresh,
 * so a narrower window does not keep a wide one's height.
 */
function useTallest(shown: string) {
  const [seen, setSeen] = useState<{ width: number; heights: Record<string, number> }>({
    width: 0,
    heights: {},
  });
  const onNatural = useCallback(
    (height: number) =>
      setSeen((s) => {
        const width = document.documentElement.clientWidth;
        const heights = s.width === width ? s.heights : {};
        if ((heights[shown] ?? 0) >= height && heights === s.heights) return s;
        return { width, heights: { ...heights, [shown]: Math.max(heights[shown] ?? 0, height) } };
      }),
    [shown],
  );
  const heights = seen.heights;
  return { onNatural, tallest: Math.max(0, ...Object.values(heights)) };
}

/**
 * Above the fold: the headline, the example's count so far with a short log, and the example
 * running below them, drawn by the job page's own trace canvas. Folder tabs on the canvas's top
 * edge switch between the examples, which otherwise play one after the other.
 */
export function LiveRun() {
  const catalog = useMemo(() => buildCatalog((nodes as { nodes: never[] }).nodes), []);
  const { example, index, frame, finished, start, still, reduced, pick } = useReplay(EXAMPLES);
  const counted = useCountUp(frame.count, still || reduced);
  const graph = useMemo(() => siteGraph(example.run.graph), [example]);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const panel = useTallest(example.id);
  const onKey = (e: KeyboardEvent) => {
    const n = EXAMPLES.length;
    // From the focused tab: the rotation may have moved the selection on since it took focus.
    const focused = tabs.current.indexOf(e.target as HTMLButtonElement);
    const from = focused < 0 ? index : focused;
    const to =
      e.key === 'ArrowRight'
        ? (from + 1) % n
        : e.key === 'ArrowLeft'
          ? (from - 1 + n) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    pick(to);
    tabs.current[to]?.focus();
  };
  return (
    <section className="site-hero" aria-labelledby="site-title">
      <div className="site-wrap site-hero-top">
        <div className="site-hero-head">
          <h1 id="site-title">
            Run <em>ffmpeg</em> on your whole library.
          </h1>
          <p>
            Build a workflow once and Transcoda runs it on every file. Nothing is replaced until it
            passes your checks.
          </p>
        </div>
        <div className="site-meter" aria-hidden="true">
          <div className="site-live">
            {example.name} · {finished ? 'finished' : 'running'}
          </div>
          <div className="site-saved">
            {counted.toFixed(example.decimals)}
            <small>{example.unit}</small>
          </div>
          <ul className="site-log">
            {frame.log.map((l) => (
              <li key={`${l.tone}${l.text}`} className={`is-${l.tone}`}>
                {l.text}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="site-run">
        <div className="site-tabs-row">
          <div className="site-wrap">
            <div className="site-tabs" role="tablist" aria-label="Examples" onKeyDown={onKey}>
              {EXAMPLES.map((ex, i) => {
                const selected = i === index;
                return (
                  <button
                    key={ex.id}
                    ref={(el) => {
                      tabs.current[i] = el;
                    }}
                    type="button"
                    role="tab"
                    id={tabId(ex.id)}
                    className="site-tab"
                    aria-selected={selected}
                    aria-controls={PANEL}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => pick(i)}
                  >
                    <TabDot
                      key={selected ? `on-${start}` : 'off'}
                      through={selected ? frame.through : null}
                      ms={still || reduced ? 0 : frame.ms}
                    />
                    {ex.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="site-panel" role="tabpanel" id={PANEL} aria-labelledby={tabId(example.id)}>
          <LibrariesProvided value={LIBRARIES}>
            <TraceCanvas
              key={example.id}
              graph={graph}
              source={frame.source}
              catalog={catalog}
              selected={null}
              onSelect={ignore}
              expanded={NO_CHAIN}
              onExpand={ignore}
              subgraphs={NO_SUBGRAPHS}
              activity={frame.activity}
              progress={frame.progress}
              interactive={false}
              fill={panel.tallest}
              onNaturalHeight={panel.onNatural}
            />
          </LibrariesProvided>
        </div>
      </div>
    </section>
  );
}
