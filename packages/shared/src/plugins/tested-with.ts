import { z } from 'zod';

/**
 * Which service builds a plugin release was tested against (SDK 1.12.0, issue 498): per service
 * id, the exact builds its recorded tests passed on, e.g. `{ "sonarr": ["4.0.20.3014"] }`. Release
 * metadata, written by the plugin release from its recorded test matrix into the manifest and the
 * catalog entry; the bundle never announces it. Display only: it never blocks a step.
 */

/** A service id (`sonarr`, `emby`): lower-case letters, digits and dashes. */
export const TESTED_SERVICE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
/** A build: one to four dot-separated numbers (`10`, `4.10.2.0`); no pre-release tags. */
export const TESTED_BUILD_PATTERN = /^\d{1,9}(\.\d{1,9}){0,3}$/;
/** Most services one release lists. */
export const MAX_TESTED_SERVICES = 16;
/** Most builds one service lists. */
export const MAX_TESTED_BUILDS = 16;

export const PluginTestedWithSchema = z
  .record(
    z.string().regex(TESTED_SERVICE_PATTERN),
    z
      .array(z.string().regex(TESTED_BUILD_PATTERN))
      .min(1)
      .max(MAX_TESTED_BUILDS)
      .refine((builds) => new Set(builds).size === builds.length, 'builds must not repeat'),
  )
  .refine(
    (r) => Object.keys(r).length >= 1 && Object.keys(r).length <= MAX_TESTED_SERVICES,
    `between 1 and ${MAX_TESTED_SERVICES} services`,
  );
export type PluginTestedWith = z.infer<typeof PluginTestedWithSchema>;

/**
 * A version's minor line: its first two numbers (`4.0.20.3014` gives `4.0`, `4.10.2.0` gives
 * `4.10`, `10` gives `10`). Leading text such as `v` and anything after the numbers (`-beta`,
 * ` (build 12)`) is ignored. Null when the text holds no number.
 */
export function versionLine(version: string): string | null {
  const m = /(\d+)(?:\.(\d+))?/.exec(version);
  if (!m) return null;
  const major = String(Number(m[1]));
  return m[2] === undefined ? major : `${major}.${Number(m[2])}`;
}

/** Numeric order of two lines (`4.9` before `4.10`). */
function compareLines(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
}

/** The distinct minor lines of a service's builds, oldest first. */
export function testedLines(builds: readonly string[]): string[] {
  const lines = new Set<string>();
  for (const b of builds) {
    const line = versionLine(b);
    if (line !== null) lines.add(line);
  }
  return [...lines].sort(compareLines);
}

/**
 * Whether `version` is on one of the tested lines (major and minor match; any patch or build).
 * Null when it cannot tell: the version holds no number.
 */
export function onTestedLine(builds: readonly string[], version: string): boolean | null {
  const line = versionLine(version);
  if (line === null) return null;
  return testedLines(builds).includes(line);
}
