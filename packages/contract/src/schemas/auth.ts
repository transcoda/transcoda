import { z } from 'zod';
import { ThemeSchema } from './settings.ts';
import { NewPasswordSchema, PermissionSchema, UsernameSchema, UserSchema } from './user.ts';
import { UserLinkMethodSchema } from './users.ts';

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
  /**
   * Single sign-on, when the server has a provider: its name for the "Sign in with ..." button.
   * Null when it is not set up.
   */
  sso: z.object({ name: z.string() }).nullable(),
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

/**
 * Signing out: the session has ended. `redirectTo` is the provider's end-session URL when a single
 * sign-on session signs out with `TRANSCODA_OIDC_LOGOUT=idp` (the browser goes there and comes
 * back to the sign-in page), else null.
 */
export const LogoutOutputSchema = z.object({
  ok: z.literal(true),
  redirectTo: z.url({ protocol: /^https?$/ }).nullable(),
});
export type LogoutOutput = z.infer<typeof LogoutOutputSchema>;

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
  /** `password`: the page asks for a password. `sso`: it signs in with single sign-on instead. */
  method: UserLinkMethodSchema,
  expiresAt: z.iso.datetime(),
  /** Using the link also revokes the account's API tokens. */
  revokeTokens: z.boolean(),
  /** The provider's name for an `sso` link; null when single sign-on is not set up. */
  sso: z.object({ name: z.string() }).nullable(),
});
export type UserLinkCheckOutput = z.infer<typeof UserLinkCheckOutputSchema>;

export const UserLinkUseInputSchema = z.object({
  token: UserLinkTokenSchema,
  password: NewPasswordSchema,
});
export type UserLinkUseInput = z.infer<typeof UserLinkUseInputSchema>;

/**
 * Where the browser goes to take up an `sso` invite link: the provider's sign-in page. The link's
 * secret travels in the request body and the server's pending sign-in, never in a URL.
 */
export const SsoInviteOutputSchema = z.object({ url: z.string() });
export type SsoInviteOutput = z.infer<typeof SsoInviteOutputSchema>;

/** The signed-in person's own single sign-on link (Settings → Account). */
export const SsoLinkOutputSchema = z.object({
  /** The provider's name; null when single sign-on is not set up. */
  provider: z.string().nullable(),
  /** The link, or null when the account has none. */
  linked: z
    .object({ createdAt: z.iso.datetime(), lastUsedAt: z.iso.datetime().nullable() })
    .nullable(),
  /** The account has a password too, so removing the link leaves a way to sign in. */
  hasPassword: z.boolean(),
});
export type SsoLinkOutput = z.infer<typeof SsoLinkOutputSchema>;
