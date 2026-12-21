import { oc } from '@orpc/contract';
import { authedErrors } from '../errors.ts';
import { WorkersListOutputSchema } from '../schemas/workers.ts';

/**
 * Remote workers, for an admin's browser session only (`settings:write`; every API token is
 * refused). A worker itself never calls a procedure: its token is for the worker routes only.
 */
export const workers = {
  list: oc
    .route({ method: 'GET', path: '/workers', tags: ['workers'], summary: 'List remote workers' })
    .errors(authedErrors)
    .output(WorkersListOutputSchema),
};
