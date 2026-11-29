import { useMemo } from 'react';
import type { NodeRef } from '../editor/trace/TraceCanvas.tsx';
import { TraceCanvas } from '../editor/trace/TraceCanvas.tsx';
import { buildCatalog } from '../hooks/use-catalog.ts';
import nodes from './nodes.json';
import { REPLAY, SITE_GRAPH } from './replay.ts';
import { useCountUp, useReplay } from './use-replay.ts';

const NO_SUBGRAPHS: ReadonlyMap<string, null> = new Map();
const NO_CHAIN: string[] = [];
const ignore = (_: NodeRef | null | string[]) => {};

/**
 * Above the fold: the headline, the space saved so far with a short log, and Save space running
 * below them, drawn by the job page's own trace canvas.
 */
export function LiveRun() {
  const catalog = useMemo(() => buildCatalog((nodes as { nodes: never[] }).nodes), []);
  const { frame, still, reduced } = useReplay(REPLAY);
  const saved = useCountUp(frame.savedGb, still || reduced);
  return (
    <section className="site-hero" aria-labelledby="site-title">
      <div className="site-wrap site-hero-top">
        <div className="site-hero-head">
          <h1 id="site-title">
            Point <em>ffmpeg</em> at your whole library.
          </h1>
          <p>
            Draw the steps once. Every file is checked before anything is replaced, and a result
            that isn’t worth it leaves the original alone.
          </p>
        </div>
        <div className="site-meter" aria-hidden="true">
          <div className="site-live">Save space · running</div>
          <div className="site-saved">
            {saved.toFixed(1)}
            <small>GB saved</small>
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
        <TraceCanvas
          graph={SITE_GRAPH}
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
        />
      </div>
    </section>
  );
}
