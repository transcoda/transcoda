import { PERMISSIONS, ROLE_IDS, type RoleId } from '@transcoda/shared';
import { z } from 'zod';

/** A role's id (`ROLES` in `@transcoda/shared`): what the user may do. */
export const RoleSchema = z.enum(ROLE_IDS as [RoleId, ...RoleId[]]);

export const PermissionSchema = z.enum(PERMISSIONS);

export const UserSchema = z.object({
  id: z.string(),
  username: z.string(),
  role: RoleSchema,
  createdAt: z.iso.datetime(),
});
export type User = z.infer<typeof UserSchema>;

/**
 * Who did something: the user (their name as it is now) and, when it went through an API token,
 * that token. A token that is gone keeps its id with a null name.
 */
export const ActorSchema = z.object({
  userId: z.string(),
  username: z.string().nullable(),
  token: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
});
export type Actor = z.infer<typeof ActorSchema>;
