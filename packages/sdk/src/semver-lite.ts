// The part of semver `lint` needs, without a dependency (the SDK may depend on zod only,
// scripts/check-deps.ts): whether a version is valid, and whether it satisfies a range the way
// `semver.satisfies(v, range, { includePrerelease: true })` does on the server. Ranges: `||`,
// space-separated comparators, `^`, `~`, `>=`, `>`, `<=`, `<`, `=`, `*`, `x` and partial versions
// (`^1`, `1.2`, `1.x`). Anything else (hyphen ranges, for one) reads as no range.

const NUM = '0|[1-9]\\d*';
const IDENT = `(?:${NUM}|\\d*[a-zA-Z-][0-9a-zA-Z-]*)`;
const VERSION = new RegExp(
  `^(${NUM})\\.(${NUM})\\.(${NUM})(?:-(${IDENT}(?:\\.${IDENT})*))?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$`,
);
const PARTIAL =
  /^(>=|<=|>|<|=|\^|~)?v?(\*|x|X|\d+)(?:\.(\*|x|X|\d+))?(?:\.(\*|x|X|\d+))?(?:-([0-9A-Za-z.-]+))?$/;

type Version = { n: [number, number, number]; pre: string[] };

function parse(v: string): Version | null {
  const m = VERSION.exec(v);
  if (!m) return null;
  return { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** True when `v` is a valid semver version, exactly as written (no `v`, no spaces). */
export function validVersion(v: string): boolean {
  return parse(v) !== null;
}

function compare(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    const d = (a.n[i] as number) - (b.n[i] as number);
    if (d !== 0) return Math.sign(d);
  }
  if (a.pre.length === 0 || b.pre.length === 0)
    return b.pre.length - a.pre.length === 0 ? 0 : a.pre.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Math.sign(Number(x) - Number(y));
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

type Test = (v: Version) => boolean;
const at = (n: [number, number, number], pre: string[] = []): Version => ({ n, pre });
// The lowest version of a bound: prerelease `0` sorts before every other prerelease.
const floor = (a: number, b: number, c: number) => at([a, b, c], ['0']);

/** One comparator (`^1.2`, `>=1.0.0`, `1.x`) as a test, or null when it is not one. */
function comparator(text: string): Test | null {
  const m = PARTIAL.exec(text);
  if (!m) return null;
  const op = m[1] ?? '';
  const wild = (s: string | undefined) => s === undefined || s === '*' || s === 'x' || s === 'X';
  const parts = [m[2], m[3], m[4]];
  const given = parts.findIndex(wild);
  const known = given === -1 ? 3 : given;
  if (parts.slice(known).some((p) => !wild(p))) return null; // 1.x.3
  if (m[5] !== undefined && known < 3) return null;
  const [a, b, c] = parts.map((p) => (wild(p) ? 0 : Number(p))) as [number, number, number];
  const exact = at([a, b, c], m[5] ? m[5].split('.') : []);
  const ge =
    (lo: Version): Test =>
    (v) =>
      compare(v, lo) >= 0;
  const lt =
    (hi: Version): Test =>
    (v) =>
      compare(v, hi) < 0;
  const both =
    (x: Test, y: Test): Test =>
    (v) =>
      x(v) && y(v);
  // The version just past what a partial version covers (`1` → 2.0.0, `1.2` → 1.3.0).
  const past =
    known === 0 ? null : known === 1 ? floor(a + 1, 0, 0) : known === 2 ? floor(a, b + 1, 0) : null;
  const base = known === 3 ? exact : floor(a, b, c);
  switch (op) {
    case '':
    case '=':
      if (known === 0) return () => true;
      return known === 3 ? (v) => compare(v, exact) === 0 : both(ge(base), lt(past as Version));
    case '>=':
      return known === 0 ? () => true : ge(base);
    case '<':
      return known === 0 ? () => false : lt(base);
    case '>':
      if (known === 0) return () => false;
      return known === 3 ? (v) => compare(v, exact) > 0 : ge(past as Version);
    case '<=':
      if (known === 0) return () => true;
      return known === 3 ? (v) => compare(v, exact) <= 0 : lt(past as Version);
    case '~': {
      if (known === 0) return () => true;
      const hi = known === 1 ? floor(a + 1, 0, 0) : floor(a, b + 1, 0);
      return both(ge(base), lt(hi));
    }
    case '^': {
      if (known === 0) return () => true;
      const hi =
        a > 0 || known === 1
          ? floor(a + 1, 0, 0)
          : b > 0 || known === 2
            ? floor(0, b + 1, 0)
            : floor(0, 0, c + 1);
      return both(ge(base), lt(hi));
    }
    default:
      return null;
  }
}

/** The range as alternatives of comparator sets, or null when it is not a range this reads. */
function parseRange(range: string): Test[][] | null {
  const sets: Test[][] = [];
  for (const alternative of range.split('||')) {
    const words = alternative
      .trim()
      .replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
      .split(/\s+/);
    const tests: Test[] = [];
    for (const w of words) {
      const t = w === '' ? () => true : comparator(w);
      if (t === null) return null;
      tests.push(t);
    }
    sets.push(tests);
  }
  return sets;
}

/** True when `range` is a range this module reads. */
export function validRange(range: string): boolean {
  return range.trim() !== '' && parseRange(range) !== null;
}

/** `semver.satisfies(version, range, { includePrerelease: true })`; false for anything invalid. */
export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  const sets = parseRange(range);
  if (v === null || sets === null) return false;
  return sets.some((tests) => tests.every((t) => t(v)));
}
