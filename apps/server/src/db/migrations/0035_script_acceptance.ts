import type { Migration } from '../migrate.ts';

/**
 * Script nodes (#477, docs/script-node.md). `accepted_scripts` lists the Script node code an admin
 * has accepted, by the SHA-256 of its text: who, through which API token (null for a session), and
 * when. A workflow version holding code not in it cannot be activated. `workflow_versions` gets
 * `script_changes`, the JSON `{ added, changed, removed }` of Script node ids whose code the save
 * changed (null when none and for every row before this). Purely additive.
 */
export const scriptAcceptance: Migration = {
  version: 35,
  name: '0035_script_acceptance',
  up(db) {
    db.exec(`
CREATE TABLE accepted_scripts (
  sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64),
  accepted_by TEXT NOT NULL,
  accepted_by_token_id TEXT,
  accepted_at TEXT NOT NULL
);
ALTER TABLE workflow_versions ADD COLUMN script_changes TEXT;
`);
  },
};
