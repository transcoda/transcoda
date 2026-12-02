import { z } from 'zod';
import { RoleSchema, UsernameSchema, UserSchema } from './user.ts';

/**
 * Where an account stands:
 * - `active`: it can sign in (it has a sign-in method, a password today).
 * - `invited`: it was invited and has no sign-in method yet; its invite link sets the password.
 * - `disabled`: it can't sign in, and its sessions and API tokens are refused.
 */
export const UserStatusSchema = z.enum(['active', 'invited', 'disabled']);
export type UserStatus = z.infer<typeof UserStatusSchema>;

/** A one-time link that is still open: an invite, or a password reset for an active account. */
export const UserLinkSchema = z.object({
  kind: z.enum(['invite', 'reset']),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  /** Using the link also revokes the account's API tokens. */
  revokeTokens: z.boolean(),
});
export type UserLink = z.infer<typeof UserLinkSchema>;

/** One account on the Users page. Never a password hash or a link's secret. */
export const ManagedUserSchema = UserSchema.extend({
  status: UserStatusSchema,
  disabledAt: z.iso.datetime().nullable(),
  /** The last sign-in (a password, or a link used); null before the first. */
  lastSignInAt: z.iso.datetime().nullable(),
  /**
   * How the account signs in: `local` (a password). A sign-in method added later (OIDC) is
   * another entry.
   */
  signInMethods: z.array(z.string()),
  /** The open link, unused and unexpired; null when there is none. */
  link: UserLinkSchema.nullable(),
});
export type ManagedUser = z.infer<typeof ManagedUserSchema>;

export const UserIdInputSchema = z.object({ id: z.string().min(1).max(64) });

/**
 * A new link for an account. `revokeTokens`: using it also revokes the account's API tokens (for a
 * password reset after a leak); off when left out.
 */
export const UserIssueLinkInputSchema = UserIdInputSchema.extend({
  revokeTokens: z.boolean().optional(),
});
export type UserIssueLinkInput = z.infer<typeof UserIssueLinkInputSchema>;

export const UserInviteInputSchema = z.object({ username: UsernameSchema, role: RoleSchema });
export type UserInviteInput = z.infer<typeof UserInviteInputSchema>;

export const UserSetRoleInputSchema = z.object({ id: z.string().min(1).max(64), role: RoleSchema });
export type UserSetRoleInput = z.infer<typeof UserSetRoleInputSchema>;

/**
 * A link just issued. `token` is its secret, shown this once: the server keeps only its hash.
 * `path` is where it opens on this server (`/invite#<token>`); the web prefixes its own origin.
 */
export const UserLinkIssuedSchema = z.object({
  user: ManagedUserSchema,
  link: UserLinkSchema.extend({ token: z.string(), path: z.string() }),
});
export type UserLinkIssued = z.infer<typeof UserLinkIssuedSchema>;
