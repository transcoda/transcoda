import { IssueSchema } from '@transcoda/shared';
import { z } from 'zod';
import { LibraryRefSchema } from './schemas/libraries.ts';
import { HealthChecksSchema } from './schemas/system.ts';
import { WorkflowRefSchema } from './schemas/workflows.ts';

/**
 * Every error code the API can raise, defined once. Procedures pick the subset
 * they can actually raise with `pickErrors`, so no error map is copy-pasted.
 */
export const errorDefs = {
  UNAUTHORIZED: { status: 401, message: 'Authentication required' },
  FORBIDDEN: { status: 403, message: 'Insufficient permissions' },
  INVALID_CREDENTIALS: { status: 401, message: 'Invalid username or password' },
  SETUP_ALREADY_DONE: { status: 409, message: 'Setup has already been completed' },
  RATE_LIMITED: {
    status: 429,
    message: 'Too many attempts',
    data: z.object({ retryAfterSeconds: z.number() }),
  },
  NOT_FOUND: { status: 404, message: 'Not found' },
  CSRF_FAILED: { status: 403, message: 'CSRF token missing or invalid' },
  /** Raised by the server's host check before routing; `data.host` is the rejected hostname. */
  HOST_NOT_ALLOWED: {
    status: 403,
    message: 'Host not allowed',
    data: z.object({ host: z.string() }),
  },
  /** Another account already has this user name (names are compared without case). */
  USERNAME_TAKEN: { status: 409, message: 'Another account already has this user name' },
  /** The change would leave the server without an enabled admin who can sign in. */
  LAST_ADMIN: {
    status: 409,
    message: 'The server needs at least one enabled admin. Make another account an admin first.',
  },
  /** A link can't be issued for a disabled account; enable it first. */
  USER_DISABLED: { status: 409, message: 'This account is disabled. Enable it first.' },
  WORKER_NAME_TAKEN: { status: 409, message: 'Another worker already has this name' },
  /** Removing the single sign-on link would leave the account no way to sign in. */
  SSO_LAST_SIGN_IN: {
    status: 409,
    message: 'Single sign-on is the only way this account signs in. Set a password first.',
  },
  /**
   * Single sign-on is not set up here (or, for roles from groups, has no role map), or the
   * provider could not be reached to start a sign-in.
   */
  SSO_UNAVAILABLE: { status: 409, message: 'Single sign-on is not available on this server' },
  /**
   * An invite or password-reset link that is unknown, used, expired, replaced by a newer link, or
   * for an account that is disabled: one answer for all, so a link reveals nothing else.
   */
  LINK_INVALID: {
    status: 410,
    message: 'This link is no longer valid. Ask an admin for a new one.',
  },
  INVALID_EXPIRY: { status: 400, message: 'Token expiry must be a valid time in the future' },
  VERSION_CONFLICT: {
    status: 409,
    message: 'The workflow was changed since you loaded it',
    data: z.object({ currentVersion: z.number().int() }),
  },
  /** The saved graph's kind differs from the workflow's kind. */
  KIND_MISMATCH: { status: 400, message: 'The graph kind does not match the workflow kind' },
  /**
   * A webhook URL sent back in its redacted form (`scheme://host/…`) that matches no stored value of
   * the same node in any version of the workflow; `nodeIds` are the nodes to enter the URL again in.
   */
  HIDDEN_URL_UNKNOWN: {
    status: 400,
    message: 'A hidden webhook URL could not be matched to a saved one. Enter the URL again.',
    data: z.object({ nodeIds: z.array(z.string()) }),
  },
  WORKFLOW_INVALID: {
    status: 422,
    message: 'The workflow has errors',
    data: z.object({ issues: z.array(IssueSchema) }),
  },
  IN_USE: {
    status: 409,
    message: 'The sub-workflow is used by other workflows',
    data: z.object({ usedBy: z.array(WorkflowRefSchema) }),
  },
  /** A path the engine will not touch; `reason` is human text such as `outside library root`. */
  PATH_REJECTED: {
    status: 400,
    message: 'The path cannot be used',
    data: z.object({ path: z.string(), reason: z.string() }),
  },
  LIBRARY_PATH_INVALID: {
    status: 400,
    message: 'The library path cannot be used',
    data: z.object({ reason: z.string() }),
  },
  LIBRARY_BUSY: { status: 409, message: 'The library has active jobs' },
  /**
   * The library exists but its folder can't be reached (an unmounted share, no permission);
   * `path` is the library's folder. Unlike NOT_FOUND, trying again later may work.
   */
  LIBRARY_UNREACHABLE: {
    status: 412,
    message: "The library folder can't be reached",
    data: z.object({ path: z.string() }),
  },
  /** Activation: the version's Library input names a library another active workflow feeds from. */
  LIBRARY_TAKEN: {
    status: 409,
    message: 'Another active workflow already takes files from this library',
    data: z.object({
      library: LibraryRefSchema,
      workflow: z.object({ id: z.string(), name: z.string(), version: z.number().int() }),
    }),
  },
  /** Activation: the version's Library input names no existing library. */
  LIBRARY_MISSING: {
    status: 400,
    message: 'Library input: no library with this id',
    data: z.object({ libraryId: z.string() }),
  },
  /**
   * Activation: the version (or a sub-workflow it pins) holds Script node code no admin has
   * accepted yet, as after an import (docs/script-node.md). `scripts` carries the code to review.
   */
  SCRIPTS_NOT_ACCEPTED: {
    status: 409,
    message:
      'An admin must accept the Script node code in this workflow before it can be activated',
    data: z.object({
      scripts: z.array(
        z.object({
          workflowId: z.string(),
          workflowName: z.string(),
          version: z.number().int(),
          nodeId: z.string(),
          title: z.string(),
          script: z.string(),
        }),
      ),
    }),
  },
  NO_FEEDING_WORKFLOW: {
    status: 400,
    message: 'No workflow given and no active workflow takes files from this library',
  },
  PLUGIN_INSTALL_FAILED: {
    status: 422,
    message: 'The plugin could not be installed',
    data: z.object({ reason: z.string() }),
  },
  PLUGIN_SETTINGS_INVALID: {
    status: 422,
    message: 'The settings are not valid',
    data: z.object({
      issues: z.array(z.object({ path: z.string(), message: z.string(), missing: z.boolean() })),
    }),
  },
  PLUGIN_NOT_RUNNING: {
    status: 409,
    message: 'The plugin is not running',
    data: z.object({ reason: z.string() }),
  },
  /** A failed deep health check (`?deep=1`): check names and ok/fail only, never a path or message. */
  UNHEALTHY: {
    status: 503,
    message: 'Unhealthy',
    data: z.object({
      status: z.literal('fail'),
      version: z.string(),
      checks: HealthChecksSchema,
    }),
  },
  JOB_NOT_ACTIVE: { status: 409, message: 'The job is not in a state that allows this' },
  /** A restore (or its undo) the files on disk don't allow; nothing moved. */
  RECYCLE_REFUSED: {
    status: 409,
    message: 'The recycle folder action was refused',
    data: z.object({ reason: z.string() }),
  },
} as const;

export type ErrorCode = keyof typeof errorDefs;

export function pickErrors<const K extends ErrorCode>(...codes: K[]): Pick<typeof errorDefs, K> {
  const out = {} as Pick<typeof errorDefs, K>;
  for (const code of codes) out[code] = errorDefs[code];
  return out;
}

/** Error sets shared by groups of procedures. */
export const authedErrors = pickErrors('UNAUTHORIZED', 'FORBIDDEN');
export const mutationErrors = pickErrors('UNAUTHORIZED', 'FORBIDDEN', 'CSRF_FAILED');
