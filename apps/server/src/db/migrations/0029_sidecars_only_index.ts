import type { Migration } from '../migrate.ts';

/**
 * A partial index over the results of jobs that only wrote subtitle files (their stored plan's
 * `sidecarsOnly`, #350). The Jobs page, the run page and `/metrics` count these apart from replaced
 * files (#366); the index makes those counts read only the matching rows, not every result. A
 * query uses it when its WHERE has the same term, `json_extract(<alias>.plan, '$.sidecarsOnly') = 1`
 * (`SIDECARS_ONLY_MATCH_SQL` in `db/repos/jobs/prior-runs.ts`). Purely additive.
 */
export const sidecarsOnlyIndex: Migration = {
  version: 29,
  name: '0029_sidecars_only_index',
  up(db) {
    db.exec(`
CREATE INDEX job_results_sidecars_only ON job_results(job_id)
  WHERE json_extract(plan, '$.sidecarsOnly') = 1;
`);
  },
};
