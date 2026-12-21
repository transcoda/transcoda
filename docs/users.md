# Users, roles and API tokens

Every account has a role, and the role decides what the account may do. The account you create at setup is an Admin. Admins add more accounts under **Settings → Users**.

## Roles

| Role | What it may do |
| --- | --- |
| **Admin** | Everything: settings, plugins, libraries, activating workflows, backups, the recycle folder, the audit log, and all the roles below |
| **Editor** | Everything an Operator may, plus create, edit, rename, duplicate and delete workflows. Activating a workflow stays with admins, and so does deleting an active one: it stops the workflow, as deactivating does |
| **Operator** | Everything a Viewer may, plus start runs and dry runs, approve or reject results, and pause, resume, cancel and retry jobs and the queue |
| **Viewer** | Read only: jobs, runs, workflows, libraries and metrics |

The pages and buttons a role can't use are hidden. If a request is refused anyway, the message says what is missing, for example "Needs an admin" or `Needs the "jobs:approve" permission`.

## Permissions

A role is a set of permissions. The first ones are also the scopes an API token can hold:

| Permission | Allows | Roles |
| --- | --- | --- |
| `read` | Reading jobs, runs, workflows, libraries, settings and the node catalogue | all |
| `metrics` | `/metrics` and `GET /api/v1/system/status` | all |
| `plan` | Dry runs | Operator, Editor, Admin |
| `jobs:create` | Real runs, "Process again", plugin triggers | Operator, Editor, Admin |
| `jobs:manage` | Pausing, resuming, canceling and retrying jobs and the queue; deleting a kept test output | Operator, Editor, Admin |
| `jobs:approve` | Approving or rejecting a result that waits at an Approval step | Operator, Editor, Admin |
| `workflows:write` | Creating, saving, renaming, duplicating and deleting workflows | Editor, Admin |
| `workflows:scripts` | Adding or changing [Script node](script-node.md) code; a token with it gets a warning when it is made | Admin |
| `libraries:write` | Adding, changing and removing libraries, and browsing server folders for them | Admin |
| `audit:read` | Reading the [audit log](audit-log.md) | Admin |

A [remote worker](workers.md)'s token has a scope of its own, `worker`, that no role grants and the API tokens page never offers: it is made when an admin adds the worker, opens nothing but the worker's own calls, and is listed under Settings → Workers, not under API tokens.

These are for a signed-in person only, never for an API token: `workflows:activate` (activate and deactivate; accepting an imported workflow's script code also needs `workflows:scripts`), `settings:write`, `plugins:manage`, `backups:manage` (back up now, download a backup), `recycle:manage` (restore, delete for good, empty) and `users:manage` (the Users page). All are Admin only.

## Adding people

Under **Settings → Users** an admin sees every account: its role, whether it is active, invited or disabled, its last sign-in and when it was made. Only admins see the page, and only in the browser: no API token and no MCP tool can add, change or disable an account.

### Invites and password resets

**Invite user** asks for a user name and a role. User names follow the same rule as at setup (1 to 64 ASCII letters, digits, `.`, `_` or `-`) and are unique without regard to case, so `Sam` and `sam` are one account. Transcoda makes the account and a one-time invite link, shown once with a Copy button. Send it to the person yourself (Transcoda sends no email); on the link's page they choose a password (12 characters at least, as at setup) and are signed in. Until then the account can't sign in.

From the row's menu an admin can make a fresh link for an enabled account at any time (a disabled account must be enabled first):

- **New invite link** for an account that hasn't chosen a password yet, for example when the first link expired or got lost.
- **Password reset link** for an account that has one. Using it replaces the password and signs that account out of every other browser. The dialog asks whether to **also revoke this account's API tokens when the link is used**, on by default: leave it on when a password or a token may have leaked, and untick it when the person only forgot their password and their scripts should keep running. A [worker](workers.md)'s token is not one of the account's API tokens and is never revoked by a reset: remove the worker under **Settings → Workers** to revoke it.

Any admin can make a reset link for any other account, other admins included. The [audit log](audit-log.md) ties the two ends together: "Issued a sign-in link" names the admin who made it (and says whether it revokes the API tokens), and "Reset the password with a link" names the account that used it, followed by "Revoked an account's API tokens" with how many when it did.

A link:

- works once, then it is spent;
- expires after **Links stay valid for** days (7 by default, 1 to 30, set at the bottom of the Users page; a change applies to links made from then on);
- stops working when a newer link is made for the same account, or when the account is disabled;
- stops working when the admin who made it is disabled or given a role that can't manage users, so a departing admin can't keep a way in;
- is a 256-bit random secret. Transcoda keeps only its hash and never shows or logs it again. It travels after `#` in the address (`https://<your server>/invite#tcl_…`), a part browsers don't send to servers or proxies, and the page removes it from the address bar as soon as it has read it.

A link that can't be used, for whatever reason, gets the same answer: "This link is no longer valid. Ask an admin for a new one." The link page is rate-limited like sign-in, apart from it.

### Changing a role and disabling

**Change role** takes effect from the account's next request, in its browser and for its API tokens.

**Disable** signs the account out everywhere at once, stops its API tokens from their next request and ends any open link. The account stays, so its name stays on what it did (jobs, approvals, workflow versions, the audit log). **Enable** lets it sign in again, and its unexpired API tokens work again.

Two rules keep the server administrable:

- An admin can't change their own role or disable their own account; another admin can.
- The server always keeps at least one enabled admin who can sign in. Demoting or disabling the last one is refused ("The server needs at least one enabled admin. Make another account an admin first."). An invited admin who hasn't chosen a password yet doesn't count.

There is no delete yet: disabling is how an account is removed.

### Locked out

If nobody can sign in as an admin (a forgotten password, or the only admin was disabled), run the reset command inside the container. It works beside the running server and prints a fresh one-time link:

```sh
docker compose exec -u 1000:1000 transcoda node /app/server/main.js --reset-admin <username>
```

- Use the `PUID:PGID` the container runs as (1000:1000 by default). Run as root, the command refuses to touch a database another user owns, because files SQLite writes beside it would then belong to root, and says which `-u` to use.
- The link is a password reset for an account that has a password, else an invite. It follows the same rules as a link from the Users page and replaces any open link of that account.
- The link starts with `TRANSCODA_PUBLIC_URL` ([env.md](env.md)) when it is set. Otherwise the command prints the path (`/invite#tcl_…`) to open on the address you use for Transcoda.
- On its own the command changes nothing else. A disabled account is refused, and an account that isn't an admin gets a note. Add `--make-admin` to also enable the account and make it an admin.
- Add `--revoke-tokens` to revoke the account's API tokens at once, before the link is even used. Without it they keep working, and the command says so. Worker tokens are left alone: remove a worker to revoke its token.
- It is recorded in the audit log as "Reset from the command line", by Transcoda itself, and the tokens it revoked as "Revoked an account's API tokens".

Once you are back in, especially if the account may have been taken over:

- Review the account's API tokens under **Settings → API tokens** (signed in as that account: each person sees only their own) and revoke any you don't recognise, or all of them if they may have leaked.
- Using the link already signed the account out of every other browser. Check the [audit log](audit-log.md) for what was done in its name, and for links issued to or by it.

## Single sign-on

Transcoda can sign people in through one OpenID Connect provider you run, such as Authentik, Authelia, Keycloak or Pocket ID, beside their passwords. It is off until you set it up with environment variables ([env.md](env.md#single-sign-on)); nothing about it is changed in the UI.

### Setting it up

Any provider that speaks OpenID Connect works the same way. The example below uses an invented provider at `https://sso.example.com/realms/home` and Transcoda at `https://transcoda.example.net`; put in your own addresses.

1. **Make a client at the provider.** Create an OpenID Connect client (often called an application) for Transcoda:
   - Flow: the authorization code flow. Transcoda always uses PKCE (S256), so turn it on or require it if the provider asks.
   - Client type: confidential, with a client secret, is the usual choice. A public client (no secret) also works; Transcoda then relies on PKCE alone.
   - Redirect URI (sometimes "callback URL"): `https://transcoda.example.net/api/auth/oidc/callback`, exactly.
   - Post-logout redirect URI, only if you want signing out to end the provider's session too (see [Signing out](#signing-out)): `https://transcoda.example.net/login`.
   - Scopes: `openid`, `profile` and `email`. For [roles from groups](#roles-from-groups), also whatever puts the groups in the ID token (often a `groups` scope or a groups mapper).
2. **Set the variables** ([env.md](env.md#single-sign-on)), for example in your compose file:

   ```yaml
   environment:
     TRANSCODA_PUBLIC_URL: https://transcoda.example.net
     TRANSCODA_OIDC_ISSUER: https://sso.example.com/realms/home
     TRANSCODA_OIDC_CLIENT_ID: transcoda
     TRANSCODA_OIDC_CLIENT_SECRET_FILE: /run/secrets/transcoda_oidc
     TRANSCODA_OIDC_NAME: Home SSO
     # Optional:
     # TRANSCODA_OIDC_LOGOUT: idp          # sign out at the provider too
     # TRANSCODA_OIDC_SESSION_DAYS: "7"    # how long a single sign-on session lasts
   ```

   The issuer is the provider's issuer URL, the address its `/.well-known/openid-configuration` lives under. Copy it from that document's `issuer` field: Transcoda checks that the provider reports exactly this value, and a trailing slash counts.
3. **Restart Transcoda.** The sign-in page now shows **Sign in with Home SSO**, with the password form folded away under **Sign in with a password**. **Settings → Users** shows the values in use under **Set on the server**.
4. **Give people a way in.** Single sign-on only signs in to an account linked to an identity at the provider: [link your own](#linking-an-account), [invite people with single sign-on](#inviting-with-single-sign-on), or let the provider's groups [make accounts at first sign-in](#accounts-at-first-sign-in).

The issuer must use `https`, unless the provider runs on the same machine (`localhost`). If the sign-in page says the provider could not be reached, the server log has the provider's own error.

### Linking an account

Single sign-on signs in to an account that is linked to your identity at the provider. Nothing is matched by email address or user name, since both can be changed at the provider.

To link your own account, sign in with your password, open **Settings → Account** and choose **Link your … account** under Single sign-on. Transcoda sends you to the provider and back; from then on the button on the sign-in page signs you in. An identity can be linked to one account only, and an account has one link. **Remove link** takes it away again; it is only offered while the account has a password, so you keep a way in, and it ends your other single sign-on sessions.

### Inviting with single sign-on

**Invite user** on the Users page offers two ways in once single sign-on is set up: **Password link**, which lets the person choose a password, or **Single sign-on**, which gives them no password at all. A single sign-on invite is a one-time link like any other; opening it shows **Sign in with Home SSO** instead of a password form. The person signs in at the provider, and that identity is linked to the invited account, which is then signed in. The link works once and expires as a password link does.

**Single sign-on link** in an account's menu makes such a link for an existing account, for example to link it again after the provider changed. It replaces any link the account had, and leaves an existing password alone.

### Accounts at first sign-in

With `TRANSCODA_OIDC_AUTO_CREATE=true` (and a role map, below), anyone who can sign in at your provider and whose groups give a role gets an account here at their first sign-in, with no password. Its name comes from the provider's `preferred_username`, else the part of the email address before `@`, else the subject id, with `-2`, `-3`, ... added when another account has that name. The name is only a name: the account is always found again by the provider's identity, never by its name or email address. Without `TRANSCODA_OIDC_AUTO_CREATE`, a sign-in by someone with no linked account is refused.

### Roles from groups

With `TRANSCODA_OIDC_ROLE_MAP`, an account's role can come from its groups at the provider instead of the Users page, for example `admin=tc-admins;editor=tc-editors;viewer=everyone`. Groups are read from the claim `TRANSCODA_OIDC_GROUPS_CLAIM` names (`groups` by default).

- Accounts made at first sign-in take their role from the provider. For any other account, choose **Change role** and then **Use groups from Home SSO**; the role changes at its next single sign-on. **Set the role here** switches back, and so does choosing a role by hand.
- At each single sign-on, such an account gets the most powerful role its groups give. A lower role narrows its API tokens at once, as a change on the Users page does.
- When none of its groups gives a role, the sign-in is refused ("None of your groups gives a role on this server") and nothing changes. To let everyone in as a viewer, map a group everyone is in to `viewer`.
- The groups never demote the last enabled admin: the account stays admin, the server logs a warning, and the audit log records it.
- The group names show where your directory's groups are and which one makes someone an admin, so only people who manage users see them: Settings → Users lists them under "Set on the server", while anyone else reading the settings (another role, or any API token, an admin's included) sees which roles are mapped but not their groups.
- The Users page shows "From Home SSO" under such an account's role, and its **Change role** dialog says "Set by your identity provider" in place of the role picker.

### How it behaves

- A single sign-on session lasts 7 days (`TRANSCODA_OIDC_SESSION_DAYS`, 1 to 30) and doesn't extend itself, so disabling someone at the provider, or changing their groups, takes effect here within that time. Signing in again is one click. Password sessions are unchanged (30 days, extended while you use Transcoda).
- Signing in ends whatever session the browser had before and starts a new one.
- A disabled account can't sign in with single sign-on either; only an admin here can enable it.
- The Users page's **Sign-in** column says how each account signs in: Password, SSO, or both. **Remove SSO link** in an account's menu takes its link away and ends its single sign-on sessions; a role that came from the provider stays as it is and is set by hand from then on.
- When a sign-in doesn't work, the sign-in page says why without the provider's own wording: it took too long or was started in another browser, the provider refused, no account is linked, the account is disabled, none of the person's groups gives a role, an invite link was no longer valid, the provider could not be reached, or there were too many attempts (failures are rate-limited per address, apart from password sign-in). The server log has the provider's details.
- Transcoda keeps only the provider's issuer and your subject id with the account, and when it was last used. It keeps no tokens from the provider. The only provider API it may call is userinfo, at sign-in, when roles come from groups and the ID token lists none.
- The [audit log](audit-log.md) records each sign-in with how it happened ("With single sign-on" or "With a password"), each failed single sign-on with its reason, each link made or removed, each account made at first sign-in, and each role set from groups.
- Passwords keep working for every account that has one, and the [reset command](#locked-out) is still the way back in when the provider is down.
- If you change `TRANSCODA_OIDC_ISSUER` (a new provider), existing links stop matching; each person links their account again.

### Signing out

**Sign out** always ends your session in Transcoda. What happens at the provider depends on `TRANSCODA_OIDC_LOGOUT`:

- `local` (the default): you stay signed in at the provider. The next **Sign in with Home SSO** may sign you straight back in without asking for anything, which is what most people at home want.
- `idp`: Transcoda also sends your browser to the provider to sign out there, and the provider sends it back to the sign-in page. Register `<TRANSCODA_PUBLIC_URL>/login` at the provider as a post-logout redirect URI, or it will refuse to send you back. Transcoda keeps no ID token, so the provider may ask you to confirm that you want to sign out.

Only a session that started with single sign-on goes to the provider; signing out of a password session never does. A provider that offers no sign-out endpoint, or can't be reached at that moment, leaves you signed out of Transcoda only, and the server logs why. Signing out at the provider ends your other Transcoda sessions only when they expire; Transcoda does not hear about sign-outs elsewhere.

## API tokens

Anyone signed in can make API tokens under **Settings → API tokens**, but never with a scope beyond their own role: the page offers only the scopes the role has, and the server refuses the rest. The check is repeated on every request, so a token never does more than its owner's role allows today: if an account's role is lowered, its tokens lose the scopes the new role lacks at once (and get them back if the role is raised again). The token list shows such a scope struck through, as not in effect.

An open live-update connection (the event stream) is checked again every 30 seconds: it ends once its token is revoked or expires, or once the account's session ends or the account is disabled.

`libraries:write` is new in this release. A token that had `jobs:manage` before the update gets it too, so it keeps working as it did.

## Who did what

Records name the person, and the token when it went through one: a workflow version saved through a token reads "saved by ada via token 'ci'", and an answer to an Approval step reads "Approved by ada via token 'home-assistant'". A run started through a token keeps the token's id. The [audit log](audit-log.md) records the same for every change.
