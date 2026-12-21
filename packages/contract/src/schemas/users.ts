import { USER_LINK_METHODS } from '@transcoda/shared';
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

/**
 * How a link is taken up: `password` sets a password; `sso` binds the person's single sign-on
 * identity to the account (no password).
 */
export const UserLinkMethodSchema = z.enum(USER_LINK_METHODS);

/** A one-time link that is still open: an invite, or a password reset for an active account. */
export const UserLinkSchema = z.object({
  kind: z.enum(['invite', 'reset']),
  method: UserLinkMethodSchema,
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
  /** How the account signs in: `local` (a password), `oidc` (single sign-on), or both. */
  signInMethods: z.array(z.string()),
  /**
   * Where the role comes from: `manual` (this page) or `idp` (the provider's groups, set at each
   * single sign-on through `TRANSCODA_OIDC_ROLE_MAP`).
   */
  roleSource: z.enum(['manual', 'idp']),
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
  /** `sso`: the link binds a single sign-on identity instead of setting a password. Default `password`. */
  method: UserLinkMethodSchema.optional(),
});
export type UserIssueLinkInput = z.infer<typeof UserIssueLinkInputSchema>;

export const UserInviteInputSchema = z.object({
  username: UsernameSchema,
  role: RoleSchema,
  /** `sso`: the invite is taken up with single sign-on, and the account gets no password. Default `password`. */
  method: UserLinkMethodSchema.optional(),
});
export type UserInviteInput = z.infer<typeof UserInviteInputSchema>;

export const UserSetRoleInputSchema = z.object({ id: z.string().min(1).max(64), role: RoleSchema });
export type UserSetRoleInput = z.infer<typeof UserSetRoleInputSchema>;

/**
 * Where an account's role comes from. `idp` needs a role map (`TRANSCODA_OIDC_ROLE_MAP`); the role
 * then changes at the account's next single sign-on. `manual` keeps the role it has now.
 */
export const UserSetRoleSourceInputSchema = z.object({
  id: z.string().min(1).max(64),
  source: z.enum(['manual', 'idp']),
});
export type UserSetRoleSourceInput = z.infer<typeof UserSetRoleSourceInputSchema>;

/** Single sign-on as the Users page needs it. Never the client secret or the role map itself. */
export const UsersSsoOutputSchema = z.object({
  /** The provider's name; null when single sign-on is not set up. */
  provider: z.string().nullable(),
  /** Roles can come from the provider's groups (`TRANSCODA_OIDC_ROLE_MAP` is set). */
  rolesFromGroups: z.boolean(),
  /** An account is made at a person's first sign-in (`TRANSCODA_OIDC_AUTO_CREATE`). */
  autoCreate: z.boolean(),
});
export type UsersSsoOutput = z.infer<typeof UsersSsoOutputSchema>;

/**
 * A link just issued. `token` is its secret, shown this once: the server keeps only its hash.
 * `path` is where it opens on this server (`/invite#<token>`); the web prefixes its own origin.
 */
export const UserLinkIssuedSchema = z.object({
  user: ManagedUserSchema,
  link: UserLinkSchema.extend({ token: z.string(), path: z.string() }),
});
export type UserLinkIssued = z.infer<typeof UserLinkIssuedSchema>;
