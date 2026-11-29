import type { Migration } from '../migrate.ts';

/**
 * What a job needs to go on waiting for approval after a restart (the Approval finish step): the
 * finish steps left, the plan and the parked output's place, as JSON. Null for a row parked before
 * this column existed: such a result cannot be picked up again, and the startup sweep fails its job
 * as before. Purely additive.
 */
export const approvalResume: Migration = {
  version: 25,
  name: '0025_approval_resume',
  up(db) {
    db.exec('ALTER TABLE job_approvals ADD COLUMN resume TEXT;');
  },
};
