import { declarativePlugin, isDeclarativeText } from '@transcoda/sdk';
import type { PluginManifest } from '@transcoda/shared';

// The "declarative" claim (#492): the UI says "No plugin code: requests only" only for a plugin
// whose manifest claims it, and that claim is held to the bundle's own bytes here (installer,
// every start, developer mode) and to how the host loaded it (`readyMismatch`). See
// docs/dev/plugins-host.md, "Declarative plugins".

/**
 * Why a manifest's `declarative` claim does not hold for these bundle bytes, or null when it holds
 * or the manifest makes none. The bytes must be what the host reads as a document (its first
 * character that is not white space is `{`, so the host never imports it) and a valid document.
 * The document is read as data only; nothing in it runs.
 */
export function declarativeClaimProblem(
  manifest: Pick<PluginManifest, 'declarative'>,
  bytes: Uint8Array,
): string | null {
  if (manifest.declarative !== true) return null;
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  if (!isDeclarativeText(text)) {
    return 'the manifest says the plugin is declarative, but its bundle is JavaScript';
  }
  try {
    declarativePlugin(JSON.parse(text));
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return `the manifest says the plugin is declarative, but its bundle is not a valid declarative document: ${why.slice(0, 200)}`;
  }
  return null;
}
