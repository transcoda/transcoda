// When a finish step behind a plugin finish step's outputs runs (SDK 1.6.0): such a step picks one
// of its outputs when it runs, after the write, so the walk lists every step behind every output
// and tags each with the outputs that must have been taken for it to run
// (docs/dev/engine.md, "Plugin finish steps with outputs").

/** One output a branching finish step must have taken. */
export interface BranchTake {
  workflowPath: string[];
  nodeId: string;
  port: string;
}

/**
 * When a step runs: when, for one of the alternatives, every listed step took the listed output.
 * `[[]]` (one empty alternative) is always; `[]` is never.
 */
export type BranchGuard = BranchTake[][];

/** The guard of a step no branching step stands before. */
export const ALWAYS: BranchGuard = [[]];

/** A branching step's key: `<path>#<node>`. */
export function branchKey(step: { workflowPath: readonly string[]; nodeId: string }): string {
  return `${step.workflowPath.join('/')}#${step.nodeId}`;
}

function altKey(alt: readonly BranchTake[]): string {
  return alt
    .map((t) => `${branchKey(t)}=${t.port}`)
    .sort()
    .join('\n');
}

/** The guard holds for any choices. */
export function isAlways(g: BranchGuard | undefined): boolean {
  return g === undefined || g.some((alt) => alt.length === 0);
}

/** `a` or `b`, without repeated or redundant alternatives (one that asks more than another). */
export function guardOr(a: BranchGuard, b: BranchGuard): BranchGuard {
  if (isAlways(a) || isAlways(b)) return ALWAYS;
  const all = [...a, ...b];
  const keys = all.map((alt) => new Set(alt.map((t) => `${branchKey(t)}=${t.port}`)));
  const out: BranchGuard = [];
  const seen = new Set<string>();
  all.forEach((alt, i) => {
    const key = altKey(alt);
    if (seen.has(key)) return;
    const mine = keys[i] as Set<string>;
    // Absorbed: another alternative asks for a strict subset of this one's takes.
    const absorbed = keys.some((other, j) => {
      if (j === i || other.size >= mine.size) return false;
      return [...other].every((k) => mine.has(k));
    });
    if (absorbed) return;
    seen.add(key);
    out.push(alt);
  });
  return out;
}

/** `g`, and `take` taken. An alternative that already needs another output of that step drops. */
export function guardAnd(g: BranchGuard, take: BranchTake): BranchGuard {
  const key = branchKey(take);
  return guardOr(
    [],
    g.flatMap((alt) => {
      const same = alt.find((t) => branchKey(t) === key);
      if (same) return same.port === take.port ? [alt] : [];
      return [
        [...alt, { workflowPath: [...take.workflowPath], nodeId: take.nodeId, port: take.port }],
      ];
    }),
  );
}

/**
 * The outputs branching steps took so far, by `branchKey`: a port, or null when the step took
 * none (it failed without naming one, or was skipped).
 */
export type BranchChoices = ReadonlyMap<string, string | null>;

/** The step runs: for one alternative every step listed has run and took the listed output. */
export function guardHolds(g: BranchGuard | undefined, taken: BranchChoices): boolean {
  if (isAlways(g)) return true;
  return (g as BranchGuard).some((alt) => alt.every((t) => taken.get(branchKey(t)) === t.port));
}

/** The step may still run: some alternative has no step that took another output (or none). */
export function guardPossible(g: BranchGuard | undefined, taken: BranchChoices): boolean {
  if (isAlways(g)) return true;
  return (g as BranchGuard).some((alt) =>
    alt.every((t) => {
      const key = branchKey(t);
      return !taken.has(key) || taken.get(key) === t.port;
    }),
  );
}
