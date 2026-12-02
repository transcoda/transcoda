/**
 * The shape of a workflow edge: out of an output on a card's right side, into an input on a card's
 * left side. Unlike a plain bezier, the line leaves and arrives along short straight runs, so the
 * arrowhead always points straight into the input, however steeply the curve between them turns.
 * (A plain bezier that turns in its last few pixels gets a head drawn at an angle, beside the
 * input's ring rather than into it.)
 */

/** Arrowhead length and width in px, the same on every edge whatever its stroke width. */
export const ARROW_SIZE = 12;

/** The straight run into the input: the head plus a little line behind it. */
export const LEAD_IN = ARROW_SIZE + 4;

/** The straight run out of the output before the line bends. */
export const LEAD_OUT = 8;

/**
 * How far short of the head's tip the line stops. Its end then sits inside the head, where the
 * head is wider than the line, so no stroke end or round cap pokes past the point.
 */
export const TIP_INSET = 7;

/** Below this height difference the straight runs shorten, so a short level edge stays straight. */
const LEVEL = 24;

/** The least sideways pull of a bend, so an edge dropping steeply still turns in a curve. */
const MIN_PULL = 16;

export interface EdgePoints {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
}

export interface EdgeShape {
  /** Drawn from the input back to the output, so a dash pattern always starts at the head. */
  path: string;
  labelX: number;
  labelY: number;
}

/** React Flow's pull for a bezier end (curvature 0.25): half the gap, or a loop when it runs back. */
function pull(dx: number): number {
  return dx >= 0 ? dx / 2 : 6.25 * Math.sqrt(-dx);
}

const n = (v: number) => Math.round(v * 100) / 100;

export function edgePath({
  sourceX: sx,
  sourceY: sy,
  targetX: tx,
  targetY: ty,
}: EdgePoints): EdgeShape {
  const dy = ty - sy;
  // Where the target sits close beside the source at nearly the same height, both straight runs
  // fit in the gap (scaled down if need be) and the line stays straight; the more the ends differ
  // in height, the closer the runs get to full length. An edge running back keeps them whole.
  const gap = tx - sx;
  const fit = gap > 0 ? Math.min(1, gap / (LEAD_IN + LEAD_OUT)) : 1;
  const level = Math.min(1, Math.abs(dy) / LEVEL);
  const scale = fit + (1 - fit) * level;
  const leadIn = Math.max(TIP_INSET + 1, LEAD_IN * scale);
  const leadOut = LEAD_OUT * scale;

  const start = tx - TIP_INSET;
  const x2 = tx - leadIn;
  const x1 = sx + leadOut;
  const c = Math.max(pull(x2 - x1), Math.min(Math.abs(dy) / 2, MIN_PULL));
  const parts = [
    `M${n(start)},${n(ty)}`,
    `L${n(x2)},${n(ty)}`,
    `C${n(x2 - c)},${n(ty)} ${n(x1 + c)},${n(sy)} ${n(x1)},${n(sy)}`,
  ];
  if (leadOut > 0) parts.push(`L${n(sx)},${n(sy)}`);
  // The bend is symmetric, so its middle is halfway between its ends.
  return { path: parts.join(' '), labelX: (x1 + x2) / 2, labelY: (sy + ty) / 2 };
}
