// What the Plugins page says about the service versions a plugin release was tested against
// (issue 498): "Tested with Sonarr 4.0 and 5.0", the exact builds, and the quiet note for a server
// outside the tested lines. Information only: none of it blocks anything.
import { onTestedLine, type PluginTestedWith, testedLines, versionLine } from '@transcoda/shared';

/** How a service id reads; an id not listed here is shown capitalised. */
const SERVICE_TITLES: Record<string, string> = {
  apprise: 'Apprise',
  bazarr: 'Bazarr',
  discord: 'Discord',
  emby: 'Emby',
  jellyfin: 'Jellyfin',
  ntfy: 'ntfy',
  plex: 'Plex',
  radarr: 'Radarr',
  seerr: 'Seerr',
  slack: 'Slack',
  sonarr: 'Sonarr',
  tmdb: 'TMDB',
};

export function serviceTitle(id: string): string {
  return SERVICE_TITLES[id] ?? `${id.charAt(0).toUpperCase()}${id.slice(1)}`;
}

/** "4.0", "4.0 and 5.0", "4.0, 4.1 and 5.0". */
function andList(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** Each service (by title) with its tested minor lines and its exact builds. */
export function testedServices(
  testedWith: PluginTestedWith,
): Array<{ id: string; title: string; lines: string; builds: string[] }> {
  return Object.entries(testedWith)
    .map(([id, builds]) => ({
      id,
      title: serviceTitle(id),
      lines: andList(testedLines(builds)),
      builds,
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** "Sonarr 4.0 and 5.0", services apart by a semicolon: "Emby 4.9 and 4.10; Sonarr 4.0". */
export function testedLinesText(testedWith: PluginTestedWith): string {
  return testedServices(testedWith)
    .map((s) => `${s.title} ${s.lines}`)
    .join('; ');
}

/** The line on a catalog card and an installed plugin's row: "Tested with Sonarr 4.0 and 5.0". */
export function testedWithText(testedWith: PluginTestedWith): string {
  return `Tested with ${testedLinesText(testedWith)}`;
}

/** The tooltip on "Tested with": what it means and what it does not promise. */
export const TESTED_WITH_TIP =
  "The versions of the service this release's recorded tests passed on. Any patch of a listed version counts as tested, though only the build shown was checked. Other versions may work too: Transcoda never blocks a step because of the version.";

/**
 * Which listed service a version reported for this plugin belongs to: the first of `candidates`
 * (the integration's id, the plugin's name, the product a search found) that is listed, else the
 * only service listed; null when none fits.
 */
export function testedServiceFor(
  testedWith: PluginTestedWith,
  candidates: ReadonlyArray<string | null | undefined>,
): string | null {
  for (const c of candidates) {
    const id = c?.trim().toLowerCase();
    if (id && Object.hasOwn(testedWith, id)) return id;
  }
  const ids = Object.keys(testedWith);
  return ids.length === 1 ? (ids[0] ?? null) : null;
}

/**
 * The quiet note for a server outside the tested lines ("Your Sonarr 3.0 isn't in the tested
 * versions (4.0 and 5.0). Steps still run."); null on a tested line (at any patch), when the
 * version holds no number or when no listed service fits.
 */
export function untestedNote(
  testedWith: PluginTestedWith | null,
  candidates: ReadonlyArray<string | null | undefined>,
  version: string | null,
): string | null {
  if (testedWith === null || version === null) return null;
  const id = testedServiceFor(testedWith, candidates);
  const builds = id === null ? undefined : testedWith[id];
  if (id === null || builds === undefined || onTestedLine(builds, version) !== false) return null;
  return `Your ${serviceTitle(id)} ${versionLine(version)} isn't in the tested versions (${andList(testedLines(builds))}). Steps still run.`;
}
