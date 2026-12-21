import { oc } from '@orpc/contract';
import { authedErrors, mutationErrors, pickErrors } from '../errors.ts';
import { OkOutputSchema } from '../schemas/auth.ts';
import {
  WorkerAddedSchema,
  WorkerAddInputSchema,
  WorkerIdInputSchema,
  WorkerSchema,
  WorkerSetEnabledInputSchema,
  WorkersListOutputSchema,
} from '../schemas/workers.ts';

/**
 * Remote workers, for an admin's browser session only (`settings:write`; every API token is
 * refused). A worker itself never calls a procedure: its token is for the worker routes only.
 */
export const workers = {
  list: oc
    .route({ method: 'GET', path: '/workers', tags: ['workers'], summary: 'List remote workers' })
    .errors(authedErrors)
    .output(WorkersListOutputSchema),
  /** A new worker and its token, which is shown this once. */
  add: oc
    .route({ method: 'POST', path: '/workers', tags: ['workers'], summary: 'Add a remote worker' })
    .errors({ ...mutationErrors, ...pickErrors('WORKER_NAME_TAKEN') })
    .input(WorkerAddInputSchema)
    .output(WorkerAddedSchema),
  /** A disabled worker gets no new jobs. */
  setEnabled: oc
    .route({
      method: 'PUT',
      path: '/workers/{id}/enabled',
      tags: ['workers'],
      summary: 'Enable or disable a remote worker',
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND') })
    .input(WorkerSetEnabledInputSchema)
    .output(WorkerSchema),
  /** Revokes the worker's token and drops its leases. */
  remove: oc
    .route({
      method: 'DELETE',
      path: '/workers/{id}',
      tags: ['workers'],
      summary: 'Remove a remote worker',
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND') })
    .input(WorkerIdInputSchema)
    .output(OkOutputSchema),
};
