# Audit log

Transcoda keeps an audit log: one record of the security-relevant things people, API tokens and AI agents did. When something unexpected happens (a workflow changed, a plugin was installed, a setting moved), it tells you who did it, when, from which address and through which door.

## Where to see it

- **Settings → Audit log** (`/settings/audit-log`) in the web UI, for admins. Filter by action, by who did it and by time; the newest entries come first, 50 at a time.
- `GET /api/v1/audit` with an admin's session or an API token that holds the `audit:read` scope (only an admin can give a token that scope). The `read` scope is not enough.
- The `list_audit_log` [MCP tool](mcp.md), for a token with `audit:read`.

Nothing in the UI, the API or MCP can change or delete an entry. The database refuses an update to an entry too; the only way entries go is the retention below.

## What an entry says

- **When**, in UTC (the page shows it in your browser's time zone).
- **Who:** a person (their user name), an API token (its name and the user it belongs to), "Not signed in" for a failed sign-in, or Transcoda itself (the `--reset-admin` command).
- **How:** the web UI (`session`), the REST API with a token (`api`), or MCP (`mcp`). A change an AI agent made over MCP says "via MCP".
- **From where:** the client's IP address. Behind a reverse proxy this is the forwarded address, when the proxy is in `TRANSCODA_TRUSTED_PROXIES` ([env.md](env.md)).
- **What and on what:** the action and its target (a workflow, a plugin, a library, a token, a file), with a few details such as the version a workflow was saved as or the fields a setting changed.

## What is recorded

| Area | Actions |
| --- | --- |
| Sign-in | The first account created (setup), sign-ins (with a password or with [single sign-on](users.md#single-sign-on)), failed sign-ins, failed single sign-ons (with the reason), sign-outs, password changes. A failed sign-in names the account only when that account exists, so a password typed into the name field is never stored. No code or token from the provider is recorded. |
| Users | Accounts invited (with the role, and whether the invite is for single sign-on), sign-in links issued (an invite, a password reset or a single sign-on link, and whether it revokes the API tokens), roles changed (from and to), accounts disabled and enabled, invites accepted, passwords reset with a link, resets from the command line, an account's API tokens revoked by a reset (with how many) ([users.md](users.md#locked-out)), single sign-on links made and removed, accounts made at their first single sign-on (with the role), roles set from the provider's groups at sign-in (from and to, or that the last admin kept the admin role), and an account's role switched between the Users page and the provider ([users.md](users.md#roles-from-groups)). A link's secret is never recorded. |
| API tokens | Created (with its scopes and expiry), revoked, and used for the first time (with its scopes, and whether through the API or MCP). |
| Workflows | Created, saved (the new version), duplicated, renamed, activated, deactivated, deleted. [Script node](script-node.md) code added, changed or removed (which nodes), and imported script code accepted. |
| Plugins | Installed, updated (from and to which version), removed, enabled, disabled, catalogs added or removed, and integration settings changed. For settings, only the names of the fields that changed are kept: a secret such as an API key is named when it changes, never its value. |
| Settings | Every change under Settings, with the new values (no setting holds a secret). |
| Workers | [Remote workers](workers.md) added, disabled, enabled and removed, with the worker's name. Its token is never recorded. |
| Libraries | Added (with its folder), changed (which options, and the new recycle folder), deleted. |
| Approvals | Results approved (the result replaces the original) or rejected, with the file's name. |
| Recycle folder | Originals restored from the recycle folder, recycled originals deleted, and a library's recycle folder emptied. |

An entry never holds a password, a token, a secret setting or a webhook URL. A catalog's address is kept without any user name, password or query in it. Media file names appear only where the action is about that file (an approval, a restore, a deletion from the recycle folder).

## How long entries are kept

180 days by default. Change it under **Settings → Audit log → Keep entries for** (1 to 3650 days); the setting is `audit.retentionDays` ([env.md](env.md#settings-in-the-database)). Older entries are removed at start and every 10 minutes after. Changing the retention is itself recorded.

## In the server log

Each entry is also written to the server log as one line with `msg: "audit"` and the action, who, how, the IP and the target (not the details), so if you ship logs elsewhere you get the audit log there too.
