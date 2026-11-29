import { useEffect, useMemo, useRef, useState } from 'react';
import { buildFrames, type Frame, type Recorded, stillFrame } from './replay.ts';

const prefersReduced = (): boolean =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** `?still` in the address: one frame, never moving (the screenshot tests). */
const wantsStill = (): boolean => new URLSearchParams(window.location.search).has('still');

/**
 * The replay's current frame, looping. With reduced motion the steps still change, but Render
 * does not fill and the counter does not count up. `still` holds one frame.
 */
export function useReplay(data: Recorded): { frame: Frame; still: boolean; reduced: boolean } {
  const [reduced] = useState(prefersReduced);
  const [still] = useState(wantsStill);
  const frames = useMemo(() => buildFrames(data, undefined, reduced), [data, reduced]);
  const [index, setIndex] = useState(() => (still ? stillFrame(frames) : 0));
  const frame = frames[index] ?? (frames[0] as Frame);
  useEffect(() => {
    if (still) return;
    const timer = setTimeout(() => setIndex((i) => (i + 1) % frames.length), frame.ms);
    return () => clearTimeout(timer);
  }, [still, frame, frames.length]);
  return { frame, still, reduced };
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
    // A new loop starts again from nothing at once; only a saving counts up.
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
