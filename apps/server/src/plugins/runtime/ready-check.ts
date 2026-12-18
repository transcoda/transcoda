import { isDeepStrictEqual } from 'node:util';
import type { HostReady, PluginManifest } from '@transcoda/shared';
import { networkOrigins } from '../network/fetch-proxy.ts';

const MANIFEST_KEYS = [
  'name',
  'version',
  'sdk',
  'nodes',
  'integration',
  'triggers',
  'hooks',
] as const;

/**
 * Why a host's `ready` does not match what was installed, or null when it does. `expected` is the
 * stored (catalog-checked) manifest; null for `--check-plugin` and dev plugins, which are held only
 * to agreeing with themselves.
 */
export function readyMismatch(ready: HostReady, expected: PluginManifest | null): string | null {
  if (expected !== null) {
    const differs = [
      ...MANIFEST_KEYS.filter((k) => !isDeepStrictEqual(ready.manifest[k], expected[k])),
      // A manifest built before SDK 1.3.0 lists no network; only one that does must match.
      ...(expected.network !== undefined &&
      !isDeepStrictEqual(ready.manifest.network ?? [], expected.network)
        ? ['network']
        : []),
      // Core probes only what the stored manifest describes; the bundle must describe the same.
      ...(expected.discovery !== undefined &&
      !isDeepStrictEqual(ready.manifest.discovery, expected.discovery)
        ? ['discovery']
        : []),
    ];
    if (differs.length > 0) {
      const { name, version } = ready.manifest;
      if (name !== expected.name || version !== expected.version) {
        const catalog =
          name === expected.name ? expected.version : `${expected.name} ${expected.version}`;
        return `manifest in bundle says ${name} ${version}, catalog says ${catalog}`;
      }
      return `the bundle's own manifest differs from the catalog entry in: ${differs.join(', ')}`;
    }
    // A stored manifest that claims "declarative" (shown as "No plugin code") holds only when the
    // host read the bundle as a document. The service checked the bytes before the fork too
    // (`declarativeClaimProblem`): this catches a host that imported it as code all the same.
    if (expected.declarative === true && ready.manifest.declarative !== true) {
      return 'the manifest says the plugin is declarative, but the plugin host loaded JavaScript';
    }
  }
  // The fetch policy is built from the manifest's list (`policyOf`), and the bundle's integration
  // must ask for exactly that list, so what the install dialog showed is what the proxy allows.
  const listed = ready.manifest.network ?? expected?.network;
  if (listed === undefined) return null;
  const asked = [...new Set(ready.integration?.allowedOrigins ?? [])];
  return isDeepStrictEqual(asked, networkOrigins(listed))
    ? null
    : "the bundle's integration asks for other hosts than its manifest lists";
}
