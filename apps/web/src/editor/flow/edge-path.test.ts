import { describe, expect, it } from 'vitest';
import { edgePath, LEAD_IN, LEAD_OUT, TIP_INSET } from './edge-path.ts';

/** The path's points in order: the start, then each command's end point. */
function points(path: string): [number, number][] {
  return path
    .split(/(?=[MLC])/)
    .map((cmd) => cmd.trim().slice(1).trim().split(/\s+/).at(-1) as string)
    .map((p) => p.split(',').map(Number) as [number, number]);
}

/** The first segment, the one the head sits on: [from, to]. */
function firstSegment(path: string) {
  const [from, to] = points(path);
  return { from, to, cmd: path.split(/(?=[MLC])/)[1]?.[0] };
}

describe('edgePath', () => {
  it('starts just short of the input and runs straight out of it, so the head points into it', () => {
    // A condition's No output into an action below it and barely to the right (the hero's case).
    const { path } = edgePath({ sourceX: 457, sourceY: 94.5, targetX: 473, targetY: 184.5 });
    const { from, to, cmd } = firstSegment(path);
    expect(cmd).toBe('L');
    expect(from).toEqual([473 - TIP_INSET, 184.5]);
    expect(to).toEqual([473 - LEAD_IN, 184.5]);
  });

  it('leaves the output along a straight run as well', () => {
    const { path } = edgePath({ sourceX: 0, sourceY: 0, targetX: 300, targetY: 100 });
    const pts = points(path);
    expect(pts.at(-2)).toEqual([LEAD_OUT, 0]);
    expect(pts.at(-1)).toEqual([0, 0]);
    expect(path.split(/(?=[MLC])/).at(-1)?.[0]).toBe('L');
  });

  it('runs a bend whose ends are level with its straight runs, so the joins have no kink', () => {
    const { path } = edgePath({ sourceX: 0, sourceY: 0, targetX: 300, targetY: 100 });
    const curve = path.split(/(?=[MLC])/).find((c) => c.startsWith('C')) as string;
    const [c1, c2, end] = curve
      .slice(1)
      .trim()
      .split(/\s+/)
      .map((p) => p.split(',').map(Number));
    expect(c1?.[1]).toBe(100);
    expect(c2?.[1]).toBe(0);
    expect(end).toEqual([LEAD_OUT, 0]);
  });

  it('keeps a short level edge straight, without folding back on itself', () => {
    const { path } = edgePath({ sourceX: 0, sourceY: 50, targetX: 16, targetY: 50 });
    const pts = points(path);
    for (const [, y] of pts) expect(y).toBe(50);
    const xs = pts.map(([x]) => x);
    // Every point steps back towards the output: the line never doubles over itself.
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeLessThanOrEqual(xs[i - 1] as number);
    expect(firstSegment(path).from).toEqual([16 - TIP_INSET, 50]);
  });

  it('keeps both straight runs on an edge that runs back to a node on the left', () => {
    const { path } = edgePath({ sourceX: 400, sourceY: 0, targetX: 100, targetY: 0 });
    expect(firstSegment(path).to).toEqual([100 - LEAD_IN, 0]);
    expect(points(path).at(-2)).toEqual([400 + LEAD_OUT, 0]);
  });

  it('puts the label halfway along the edge', () => {
    const { labelX, labelY } = edgePath({ sourceX: 0, sourceY: 0, targetX: 300, targetY: 100 });
    expect(labelX).toBe((LEAD_OUT + 300 - LEAD_IN) / 2);
    expect(labelY).toBe(50);
  });
});
