import type { Migration } from '../migrate.ts';

/**
 * A queued job held until there is room for its result to wait for approval
 * (`TRANSCODA_APPROVAL_MAX_GB`): the bytes it needs, or null when nothing holds it. The scheduler
 * passes held jobs over and lets them go once results are answered and room frees up. Purely
 * additive: every existing job is not held.
 */
export const approvalRoom: Migration = {
  version: 27,
  name: '0027_approval_room',
  up(db) {
    db.exec('ALTER TABLE jobs ADD COLUMN approval_room_bytes INTEGER;');
  },
};
