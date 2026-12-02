import type { Migration } from '../migrate.ts';

/**
 * Who attested an installed plugin's build, as checked at install or update (#438): the signing
 * workflow's identity from the Sigstore certificate. NULL on every existing row and for plugins
 * from a custom catalog, which have no attestation. Purely additive.
 */
export const pluginAttestedBy: Migration = {
  version: 30,
  name: '0030_plugin_attested_by',
  up(db) {
    db.exec(`
ALTER TABLE plugins ADD COLUMN attested_by TEXT;
`);
  },
};
