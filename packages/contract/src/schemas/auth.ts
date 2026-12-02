import { z } from 'zod';
import { ThemeSchema } from './settings.ts';
import { NewPasswordSchema, PermissionSchema, UsernameSchema, UserSchema } from './user.ts';

export const CredentialsSchema = z.object({
  username: UsernameSchema,
  password: NewPasswordSchema,
});
export type Credentials = z.infer<typeof CredentialsSchema>;

/** Applied before sign-in and on every page. */
export const AppearanceSchema = z.object({ theme: ThemeSchema, serverName: z.string().nullable() });
export type Appearance = z.infer<typeof AppearanceSchema>;

export const MeOutputSchema = z.object({
  setupRequired: z.boolean(),
  user: UserSchema.nullable(),
  /**
   * What this session may do: its role's permissions (`ROLES` in `@transcoda/shared`). Empty for
   * an anonymous caller. The web hides what is not here; the server checks every call anyway.
   */
  permissions: z.array(PermissionSchema),
  csrfToken: z.string().nullable(),
  /** serverName is null for an anonymous caller. */
  appearance: AppearanceSchema,
});
export type MeOutput = z.infer<typeof MeOutputSchema>;

export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  /** The same 12..1024 rule as setup. */
  newPassword: NewPasswordSchema,
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInputSchema>;

export const OkOutputSchema = z.object({ ok: z.literal(true) });
export type OkOutput = z.infer<typeof OkOutputSchema>;

export const AuthUserOutputSchema = z.object({ user: UserSchema });
export type AuthUserOutput = z.infer<typeof AuthUserOutputSchema>;

/**
 * The secret of an invite or password-reset link (the part after `#` in `/invite#...`): `tcl_` and
 * 43 base64url characters (32 random bytes). Anything else is refused before any lookup.
 */
export const UserLinkTokenSchema = z.string().regex(/^tcl_[A-Za-z0-9_-]{43}$/, 'Not a link token');

export const UserLinkCheckInputSchema = z.object({ token: UserLinkTokenSchema });

/** What the link page shows before the password is chosen. */
export const UserLinkCheckOutputSchema = z.object({
  username: z.string(),
  /** `invite`: the account's first password. `reset`: a new password for an existing account. */
  kind: z.enum(['invite', 'reset']),
  expiresAt: z.iso.datetime(),
  /** Using the link also revokes the account's API tokens. */
  revokeTokens: z.boolean(),
});
export type UserLinkCheckOutput = z.infer<typeof UserLinkCheckOutputSchema>;

export const UserLinkUseInputSchema = z.object({
  token: UserLinkTokenSchema,
  password: NewPasswordSchema,
});
export type UserLinkUseInput = z.infer<typeof UserLinkUseInputSchema>;
