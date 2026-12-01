import { OFFICIAL_CATALOG_URL } from '../../platform/official-plugins.ts';
import { type AttestationTarget, attestationChecker } from '../trust/attestation.ts';
import type { ServiceOps } from './ops.ts';

/**
 * The build attestation check install and update run before they download (#438). A bundle from
 * the official catalog must carry a build provenance from the plugins repository's release
 * workflow, or it is refused; the identity that attested it is stored with the plugin, so a start
 * never asks the network again. Custom catalogs (and a catalog url overridden by
 * TRANSCODA_PLUGIN_CATALOG_URL) publish no attestation: nothing is checked and nothing stored.
 */
export async function attestFor(
  ops: ServiceOps,
  catalogUrl: string,
  target: AttestationTarget,
): Promise<{ ok: true; attestedBy: string | null } | { ok: false; reason: string }> {
  if (catalogUrl !== OFFICIAL_CATALOG_URL) return { ok: true, attestedBy: null };
  const result = await attestationChecker({ token: ops.deps.config.catalogToken })(target);
  if (result.ok) return result;
  ops.deps.log.warn({
    msg: 'plugin build attestation not verified',
    plugin: target.name,
    version: target.version,
    reason: result.reason,
  });
  return { ok: false, reason: `build attestation not verified: ${result.reason}` };
}
