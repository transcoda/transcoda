// Which release is the latest: the one with the highest plain v<major>.<minor>.<patch> tag. A patch
// cut from an older line (v0.2.1 after v0.3.0, docs/releasing.md) is a release but never the
// latest, so it must not take the `latest` image tag or GitHub's "Latest" badge.
//
//   git tag --list 'v*' | node scripts/release-latest.ts v0.2.1   prints true or false
//   gh release list ... | node scripts/release-latest.ts --highest prints the highest plain tag
//
// Reads candidate tags one per line on stdin; anything that is not a plain v<x>.<y>.<z> (a
// pre-release, sdk-v1.0.0, a typo) is ignored. No dependencies: docker.yml and verify-image.yml
// run it with plain Node, without an install. Rules: docs/dev/ci-release.md.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PLAIN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The numeric parts of a plain release tag, or undefined for anything else. */
function parts(tag: string): [number, number, number] | undefined {
  const m = PLAIN.exec(tag);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** The highest plain release tag among `tags`, or undefined when there is none. */
export function highestRelease(tags: readonly string[]): string | undefined {
  let best: { tag: string; v: [number, number, number] } | undefined;
  for (const raw of tags) {
    const tag = raw.trim();
    const v = parts(tag);
    if (v && (!best || compare(v, best.v) > 0)) best = { tag, v };
  }
  return best?.tag;
}

/**
 * Whether `tag` is the latest release given every existing tag: a plain release tag that no other
 * plain tag outranks. `tag` itself counts even when `tags` does not list it yet.
 */
export function isLatestRelease(tag: string, tags: readonly string[]): boolean {
  const v = parts(tag);
  if (!v) return false;
  const highest = highestRelease(tags);
  const h = highest === undefined ? undefined : parts(highest);
  return h === undefined || compare(v, h) >= 0;
}

/** What the command prints for `args` and the tags on stdin; throws on bad input. */
export function command(args: readonly string[], stdin: string): string {
  const tags = stdin.split('\n').filter(Boolean);
  if (args.length === 1 && args[0] === '--highest') {
    const highest = highestRelease(tags);
    if (!highest) throw new Error('no plain v<major>.<minor>.<patch> tag on stdin');
    return highest;
  }
  if (args.length === 1 && args[0] && !args[0].startsWith('-')) {
    return String(isLatestRelease(args[0], tags));
  }
  throw new Error('usage: node scripts/release-latest.ts <tag> | --highest (tags on stdin)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(command(process.argv.slice(2), readFileSync(0, 'utf8')));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
