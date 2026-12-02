import { PERMISSIONS, ROLE_IDS, type RoleId } from '@transcoda/shared';
import { z } from 'zod';

/** A role's id (`ROLES` in `@transcoda/shared`): what the user may do. */
export const RoleSchema = z.enum(ROLE_IDS as [RoleId, ...RoleId[]]);

export const PermissionSchema = z.enum(PERMISSIONS);

/**
 * A user name, as setup, sign-in and invites take it: 1 to 64 letters, digits, `.`, `_` or `-`.
 * Names are unique without regard to case (`ada` and `Ada` are one account).
 */
export const UsernameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9._-]+$/i);

/** A new password: 12 to 1024 characters (setup, a password change, an invite or reset link). */
export const NewPasswordSchema = z.string().min(12).max(1024);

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
