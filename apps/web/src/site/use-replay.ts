import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Example } from './examples.ts';
import { buildFrames, type Frame, stillFrame } from './replay.ts';

const REDUCED = '(prefers-reduced-motion: reduce)';

/** Whether the visitor asks for reduced motion, following a change while the page is open. */
function useReducedMotion(): boolean {
  const query = useMemo(
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED) : null),
    [],
  );
  const [reduced, setReduced] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [query]);
  return reduced;
}

/** `?still` in the address: one frame, never moving (the screenshot tests). */
const wantsStill = (): boolean => new URLSearchParams(window.location.search).has('still');

/** Where the hero is: which example, which of its frames, and whether the examples rotate. */
interface Position {
  example: number;
  frame: number;
  rotate: boolean;
  /** Counts the starts, so picking the example that plays starts it again. */
  start: number;
}

export interface Replay {
  /** The example on show, and its index. */
  example: Example;
  index: number;
  frame: Frame;
  /** The run has ended and stays (a picked example). */
  finished: boolean;
  /** Counts the starts of an example (a new start draws its tab's ring afresh). */
  start: number;
  still: boolean;
  reduced: boolean;
  /** Plays example `i` from its start and stops the rotation. */
  pick: (i: number) => void;
}

/**
 * The hero's replay. The examples play one after the other, each from its first frame to its
 * finished run. Picking one plays it from the start and stops there: no more rotation. Reduced
 * motion plays the same steps (the job page updates under it too); only the loops and eases stop
 * (site.css, tokens.css), and the count jumps instead of counting up. `still` holds one frame of
 * the first example.
 */
export function useReplay(examples: readonly Example[]): Replay {
  const reduced = useReducedMotion();
  const [still] = useState(wantsStill);
  const [pos, setPos] = useState<Position>(() => {
    const first = examples[0];
    const frame = still && first ? stillFrame(buildFrames(first.run, first.demos)) : 0;
    return { example: 0, frame, rotate: true, start: 0 };
  });
  const example = examples[pos.example] ?? (examples[0] as Example);
  const frames = useMemo(() => buildFrames(example.run, example.demos), [example]);
  const at = Math.min(pos.frame, frames.length - 1);
  const frame = frames[at] as Frame;
  const last = at === frames.length - 1;
  useEffect(() => {
    if (still || (last && !pos.rotate)) return;
    const timer = setTimeout(
      () =>
        setPos((p) =>
          last
            ? { ...p, example: (p.example + 1) % examples.length, frame: 0, start: p.start + 1 }
            : { ...p, frame: at + 1 },
        ),
      frame.ms,
    );
    return () => clearTimeout(timer);
    // `pos` itself: picking the example that plays starts its first frame's timer afresh.
  }, [still, last, at, frame, pos, examples.length]);
  // Held still (`?still`), a picked example shows its finished run, not its empty start.
  const pick = useCallback(
    (i: number) =>
      setPos((p) => ({
        example: i,
        frame: still ? Number.MAX_SAFE_INTEGER : 0,
        rotate: false,
        start: p.start + 1,
      })),
    [still],
  );
  return {
    example,
    index: pos.example,
    frame,
    finished: last && !pos.rotate,
    start: pos.start,
    still,
    reduced,
    pick,
  };
}

/** `target`, counted up to over a short time; at once with `instant` or when it goes down. */
export function useCountUp(target: number, instant: boolean): number {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    const from = current.current;
    const set = (v: number) => {
      current.current = v;
      setShown(v);
    };
    // A new run starts again from nothing at once; only a gain counts up.
    if (instant || target <= from || typeof requestAnimationFrame !== 'function') {
      set(target);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 900);
      set(from + (target - from) * t);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, instant]);
  return shown;
}
