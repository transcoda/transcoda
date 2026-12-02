// What the Plugins page says: state words, the install warnings and the remove confirmation.
import type {
  NodeInfo,
  PluginSettingsGetOutput,
  PluginSummary,
  PluginUpdateCheckOutput,
} from '@transcoda/contract';
import { fmtAgo } from '../../lib/time.ts';

/** 'running' | 'starting' | 'restarting in 12 s' | 'stopped: <reason>' | 'disabled'. */
export function stateLabel(p: PluginSummary, now: Date): string {
  switch (p.state) {
    case 'running':
      return 'running';
    case 'starting':
      return 'starting';
    case 'restarting': {
      const at = p.nextRestartAt === null ? Number.NaN : Date.parse(p.nextRestartAt);
      const seconds = Number.isNaN(at) ? 0 : Math.max(0, Math.ceil((at - now.getTime()) / 1000));
      return `restarting in ${seconds} s`;
    }
    case 'stopped':
      return p.stateReason ? `stopped: ${p.stateReason}` : 'stopped';
    case 'disabled':
      return 'disabled';
  }
}

/** The install dialog's Source row: where the build came from. */
export function provenanceSource(official: boolean): string {
  return official ? 'Official catalog, built from public source' : 'A custom catalog';
}

const capitalised = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** docs/plugins.md on GitHub: where the server log is and how to read a plugin's lines in it. */
export const SERVER_LOG_DOCS =
  'https://github.com/transcoda/transcoda/blob/main/docs/plugins.md#server-log';

/**
 * What the install dialog says when an install failed: whose and why, in plain words. A plugin
 * that exited on start reads "ntfy didn't start (exit code 1).". The dialog adds the next step
 * ("See the server log or try again.") with the log words as a link to {@link SERVER_LOG_DOCS}.
 */
export function installFailureText(title: string, reason: string): string {
  const text = reason.trim().replace(/\.$/, '');
  const crashed = /^plugin crashed on start:\s*/i.exec(text);
  if (!crashed) return `${title} didn't install: ${capitalised(text)}.`;
  const why = text.slice(crashed[0].length);
  const code = /^exited with code (\S+)$/.exec(why);
  if (code) return `${title} didn't start (exit code ${code[1]}).`;
  return `${title} didn't start: ${capitalised(why)}.`;
}

/** The install dialog's Signature row: the catalog's signing keys, or "Unsigned". */
export function provenanceSignature(keyIds: readonly string[]): string {
  if (keyIds.length === 0) return 'Unsigned';
  return `Signed with key${keyIds.length > 1 ? 's' : ''} ${keyIds.join(', ')}`;
}

/** The tooltip on the install dialog's Build proof row. */
export const ATTESTATION_TIP =
  'Proof from GitHub that this plugin was built from the public source in the transcoda-plugins repository, so the code you run in Transcoda is exactly the code you can read there.';

/**
 * A declarative plugin (issue 492): the chip on its row and the install dialog's Kind row. Shown only
 * when the server confirmed the claim: the manifest says so, the catalog entry agrees and the
 * bytes are a document the plugin host reads as data.
 */
export const DECLARATIVE_CHIP = 'No plugin code';
export const DECLARATIVE_TEXT = 'No plugin code: requests only';
export const DECLARATIVE_TIP =
  'A declarative plugin: a document that lists its settings and the requests it sends. Transcoda checks that the file really is such a document and reads it as data, so none of it runs as code. It still sends your settings to the addresses you enter.';

/** The alert on an installed plugin the blocklist names. */
export function blockedText(b: { reason: string }): string {
  return `Blocklisted: ${b.reason}`;
}

/** Only web links become links: advisory and attestation urls come from documents we do not write. */
export function webLink(url: string | null): string | null {
  if (url === null) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

export const CUSTOM_CATALOG_WARNING =
  'Plugins are code that runs inside Transcoda. Only install from sources you trust. The sandbox limits what a plugin can do, but it is not a wall; an unsigned catalog is only as trustworthy as whoever controls its URL.';

/** The design's "Security promise", verbatim; paragraphs are separated by a blank line. */
export const SECURITY_PROMISE = `Plugins are code that runs inside Transcoda. Treat installing one like installing software on the server. Each plugin runs in its own process under Node's permission model: it can read only its own bundle, cannot write files, start programs, load native code or read other plugins' settings, and it never touches your media or the database — Transcoda does all file work and gives plugins data only. Its memory and the time each call may take are limited, and a plugin that crashes is restarted and, if it keeps crashing, stopped, with its nodes marked in the editor.

This is accident protection, not a wall. A plugin reaches the network only through Transcoda's controlled HTTP client, which connects only to the servers its settings allow: Node's permission model refuses sockets and DNS lookups of its own, so only a flaw in that model would get past it. A malicious plugin could still exhaust memory the heap limit does not count. In the Docker image every plugin process runs as an unprivileged user of its own, so it cannot signal Transcoda's own process or another plugin's, or read \`/config\` (with \`PLUGIN_UID_COUNT=1\` all plugins share one user and can signal each other); outside the image, when the container is started with \`--user\`, or with \`TRANSCODA_PLUGIN_ISOLATION=off\`, plugins share Transcoda's user and can do all three. The official catalog only lists builds made by our CI from the public source, signed with a key this version of Transcoda knows; the signature and checksum are verified before every start, and a blocklist we publish stops known-bad builds within an hour. Custom catalogs are unsigned unless you pin their key, and show a warning for this reason. Install only what you would run on the server yourself.`;

/**
 * The remove confirmation. A removed plugin's nodes read "plugin missing" in the editor (design
 * N6; "unknown node" is left for a core or un-namespaced type the server does not know).
 */
export function removeConfirmText(
  name: string,
  usedBy: Array<{ name: string; active: boolean }>,
): string {
  let text = `Remove ${name}? Its settings are deleted too.`;
  if (usedBy.length > 0) {
    const names = usedBy.map((w) => w.name).join(', ');
    text +=
      usedBy.length === 1
        ? ` 1 workflow uses its nodes and will show "plugin missing": ${names}.`
        : ` ${usedBy.length} workflows use its nodes and will show "plugin missing": ${names}.`;
  }
  const active = usedBy.filter((w) => w.active).map((w) => w.name);
  if (active.length > 0) {
    text += ` ${active.join(', ')} ${active.length === 1 ? 'is' : 'are'} active and will stop running until a version without these nodes is activated.`;
  }
  return text;
}

/** The Disable confirmation (asked only when workflows use the plugin). */
export function disableConfirmText(
  name: string,
  usedBy: Array<{ name: string; active: boolean }>,
): string {
  const names = usedBy.map((w) => w.name).join(', ');
  let text = `Disable ${name}? ${usedBy.length === 1 ? '1 workflow uses its nodes and they' : `${usedBy.length} workflows use its nodes and they`} will show "plugin not running": ${names}.`;
  const active = usedBy.filter((w) => w.active).map((w) => w.name);
  if (active.length > 0) {
    text += ` ${active.join(', ')} ${active.length === 1 ? 'is' : 'are'} active and will stop running until ${name} is enabled again.`;
  }
  return text;
}

/** The badge on an installed plugin's row: always a word, the tone only colours it. */
export interface PluginStatus {
  tone: 'ok' | 'error' | 'warning' | 'neutral';
  label: string;
}

const FAILED_TEST: Record<string, string> = {
  unreachable: "Can't reach server",
  unauthorized: 'Access refused',
  'wrong-product': 'Wrong server',
  'too-old': 'Server too old',
};

/**
 * A plugin that does not run says so first (Blocked, Stopped, Restarting, Starting, Disabled);
 * a running one with settings says how its last stored connection test went, else Running.
 */
export function statusOf(p: PluginSummary, now: Date): PluginStatus {
  if (p.blocked) return { tone: 'error', label: 'Blocked' };
  switch (p.state) {
    case 'stopped':
      return { tone: 'error', label: 'Stopped' };
    case 'restarting': {
      const label = stateLabel(p, now);
      return { tone: 'warning', label: label.charAt(0).toUpperCase() + label.slice(1) };
    }
    case 'starting':
      return { tone: 'neutral', label: 'Starting' };
    case 'disabled':
      return { tone: 'neutral', label: 'Disabled' };
    case 'running':
      break;
  }
  if (!p.hasIntegration) return { tone: 'ok', label: 'Running' };
  if (p.lastTest === null) return { tone: 'warning', label: 'Not tested' };
  if (p.lastTest.ok) return { tone: 'ok', label: 'Connected' };
  return { tone: 'error', label: FAILED_TEST[p.lastTest.kind ?? 'other'] ?? 'Test failed' };
}

/** "Used by TV cleanup, Movie shrink"; past three names, "and 2 more". */
export function usedByText(usedBy: ReadonlyArray<{ name: string }>): string {
  if (usedBy.length === 0) return 'Not used by any workflow yet';
  const names = usedBy.slice(0, 3).map((w) => w.name);
  const rest = usedBy.length - names.length;
  return `Used by ${names.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/**
 * Whether an update needs a person to look first: it would stop or hold a workflow, write a
 * version for review, or could not be checked at all. Otherwise it updates with one click.
 */
export function updateNeedsLook(check: PluginUpdateCheckOutput): boolean {
  return check.wouldBreak.length > 0 || check.needsReview.length > 0 || check.unknown;
}

/** One place a plugin may send requests to: a fixed origin, or a url setting by its label. */
export type NetworkEntry = { origin: string } | { setting: string; label: string };

/** `discord.com` (an https origin by its host), `http://…` in full, or the setting in words. */
export function networkEntryText(e: NetworkEntry): string {
  if ('setting' in e) return `The ${e.label} you enter in its settings`;
  return e.origin.startsWith('https://') ? e.origin.slice('https://'.length) : e.origin;
}

/** An entry's identity: a setting by its key (not its label), an origin as written. */
export const networkKey = (e: NetworkEntry): string =>
  'setting' in e ? `setting:${e.setting}` : `origin:${e.origin}`;

/**
 * The entries of `next` that `installed` does not have (a setting counts by its key, not its
 * label). Nothing when either list is unknown: a build from before the lists says nothing.
 */
export function addedHosts(
  installed: readonly NetworkEntry[] | null,
  next: readonly NetworkEntry[] | null,
): NetworkEntry[] {
  if (installed === null || next === null) return [];
  const known = new Set(installed.map(networkKey));
  return next.filter((e) => !known.has(networkKey(e)));
}

/**
 * What an update from `installed` to `target` does to the hosts, from the plugin's catalog entry:
 * the target's list (undefined when the catalog does not list the target) and what it adds.
 */
export function updateHosts(
  entry: { versions: ReadonlyArray<{ version: string; network: NetworkEntry[] | null }> } | null,
  installed: string,
  target: string,
): { network: NetworkEntry[] | null | undefined; added: NetworkEntry[] } {
  const find = (v: string) => entry?.versions.find((x) => x.version === v);
  const next = find(target);
  return {
    network: next?.network,
    added: addedHosts(find(installed)?.network ?? null, next?.network ?? null),
  };
}

/** Under the hosts: what Transcoda enforces, and the limit the security promise states. */
export const NETWORK_NOTE =
  "Transcoda's HTTP client lets this plugin reach only what is listed here, and the sandbox refuses connections the plugin opens on its own.";
export const NETWORK_NONE = 'Nothing: it makes no network requests through Transcoda';
export const NETWORK_UNLISTED = 'Not listed: this build predates host lists.';
/** A catalog entry without a list: built before host lists, or a custom catalog that leaves it out. */
export const NETWORK_UNLISTED_CATALOG =
  "Not listed: the catalog doesn't say which hosts this build connects to.";

/** "Test failed 2 min ago: connection refused" (the plugin's own message, never a secret). */
export function testSentence(
  last: NonNullable<PluginSettingsGetOutput['lastTest']>,
  now: Date,
): string {
  return `Test ${last.result.ok ? 'passed' : 'failed'} ${fmtAgo(last.at, now)}: ${last.result.message}`;
}

/**
 * What a failed connection costs, from the plugin's nodes: finish steps in one phase skip only
 * their own part (they run after the file is written); anything else, a generic line.
 */
export function testEffect(
  title: string,
  nodes: readonly Pick<NodeInfo, 'kind' | 'finishPhase'>[],
): string {
  const phases = new Set(nodes.map((n) => (n.kind === 'finish' ? n.finishPhase : null)));
  const only = phases.size === 1 ? [...phases][0] : null;
  if (only === 'media-server')
    return 'Files are still replaced; only the library refresh is skipped.';
  if (only === 'library-manager') {
    return `Files are still replaced; only the rescan in ${title} is skipped.`;
  }
  if (only === 'notify') return `Jobs still finish; only the ${title} notification is skipped.`;
  return `Steps that need ${title} won't work until it connects.`;
}
