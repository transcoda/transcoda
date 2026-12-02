import type { Migration } from '../migrate.ts';

/**
 * Who did what, through which token (#312). A run started and a workflow version saved through an
 * API token keep the token's id beside the user id (`created_by_token_id`; null for a session and
 * for every row before this). A job's answer at an Approval step is kept on the job, structured:
 * approved or rejected, when, the user id and the token id (the trace keeps its sentence too). No
 * foreign keys: the record outlives the token. Purely additive.
 */
export const actorTokens: Migration = {
  version: 33,
  name: '0033_actor_tokens',
  up(db) {
    db.exec(`
ALTER TABLE runs ADD COLUMN created_by_token_id TEXT;
ALTER TABLE workflow_versions ADD COLUMN created_by_token_id TEXT;
ALTER TABLE jobs ADD COLUMN approval_answer TEXT CHECK (approval_answer IN ('approved', 'rejected'));
ALTER TABLE jobs ADD COLUMN approval_at TEXT;
ALTER TABLE jobs ADD COLUMN approval_by TEXT;
ALTER TABLE jobs ADD COLUMN approval_token_id TEXT;
`);
  },
};
