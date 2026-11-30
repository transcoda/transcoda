import type { PluginDiscoverOutput } from '@transcoda/contract';

// The words of Auto-discover: what a find is called, what was searched and why nothing turned up.

type Found = PluginDiscoverOutput['found'][number];
type Looked = PluginDiscoverOutput['looked'];

/** "a", "a and b", "a, b and c" */
export function listWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** How a find was found, as a word (never colour alone). */
export function viaWord(via: Found['via'], looked: Looked): string {
  switch (via) {
    case 'name':
      return 'Docker name';
    case 'gateway':
      return looked.bridge ? 'Docker host' : 'gateway';
    case 'broadcast':
      return 'announced';
    case 'network':
      return 'network';
  }
}

/** `Sonarr`, `Jellyfin 10.10.3 "Den"`: the product, the version when known and the name. */
export function foundLabel(f: Found): string {
  return [f.product, f.version, f.name ? `“${f.name}”` : null].filter(Boolean).join(' ');
}

/** The line after a find is put in the URL field. */
export function filledText(f: Found, needsKey: boolean): string {
  const next = needsKey ? 'Enter its API key, then Save and test.' : 'Save and test to use it.';
  return `Found ${foundLabel(f)} at ${f.url}. ${next}`;
}

/** What a search looked at, for "No Sonarr found. Looked for …". */
export function lookedText(looked: Looked): string {
  const where: string[] = [];
  if (looked.names.length > 0) {
    where.push(`the ${looked.names.length === 1 ? 'name' : 'names'} ${listWords(looked.names)}`);
  }
  if (looked.gateway) {
    where.push(`${looked.bridge ? 'the Docker host' : 'the gateway'} ${looked.gateway}`);
  }
  if (looked.broadcast) where.push('servers that answer on the network');
  for (const net of looked.networks) where.push(`the addresses on ${net}`);
  const ports = `${looked.ports.length === 1 ? 'port' : 'ports'} ${listWords(looked.ports.map(String))}`;
  return where.length > 0 ? `Looked at ${listWords(where)}, on ${ports}.` : `Looked on ${ports}.`;
}

/** The whole "nothing found" text: what was searched, then what the admin can do. */
export function noneFoundText(title: string, looked: Looked, stoppedEarly: boolean): string[] {
  const example = `http://192.168.1.20:${looked.ports[0] ?? 80}`;
  const lines = [`No ${title} found. ${lookedText(looked)}`];
  if (stoppedEarly) lines.push(STOPPED_EARLY);
  if (looked.bridge) {
    lines.push(
      `Transcoda runs in a Docker bridge network and can't see your home network: put ${title} on the same Docker network, or type its address (for example ${example}).`,
    );
  } else if (looked.networks.length === 0) {
    lines.push(`Search the local network too, or type its address (for example ${example}).`);
  } else {
    lines.push(`Type its address instead (for example ${example}).`);
  }
  return lines;
}

export const STOPPED_EARLY =
  'The search stopped after 10 seconds; some addresses were not checked.';

/** A search the server refused for now (`RATE_LIMITED`). */
export function rateLimitedText(retryAfterSeconds: number | null): string {
  // The server asks a caller to wait 10 s while another search runs, longer when they ran too many.
  if (retryAfterSeconds === null || retryAfterSeconds <= 10) {
    return 'A search is already running; try again in a moment.';
  }
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many searches; try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}
