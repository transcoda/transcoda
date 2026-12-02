# Users, roles and API tokens

Every account has a role, and the role decides what the account may do. The account you create at setup is an Admin. Adding more accounts comes in a later release ([#312](https://github.com/transcoda/transcoda/issues/312)); until then the server has one account and it can do everything.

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

These are for a signed-in person only, never for an API token: `workflows:activate` (activate and deactivate; accepting an imported workflow's script code also needs `workflows:scripts`), `settings:write`, `plugins:manage`, `backups:manage` (back up now, download a backup), `recycle:manage` (restore, delete for good, empty) and `users:manage` (for the Users page to come). All are Admin only.

## API tokens

Anyone signed in can make API tokens under **Settings → API tokens**, but never with a scope beyond their own role: the page offers only the scopes the role has, and the server refuses the rest. The check is repeated on every request, so a token never does more than its owner's role allows today: if an account's role is lowered, its tokens lose the scopes the new role lacks at once (and get them back if the role is raised again). The token list shows such a scope struck through, as not in effect.

An open live-update connection (the event stream) is checked again every 30 seconds: it ends once its token is revoked or expires, or once the account's session ends or the account is disabled.

`libraries:write` is new in this release. A token that had `jobs:manage` before the update gets it too, so it keeps working as it did.

## Who did what

Records name the person, and the token when it went through one: a workflow version saved through a token reads "saved by ada via token 'ci'", and an answer to an Approval step reads "Approved by ada via token 'home-assistant'". A run started through a token keeps the token's id. The [audit log](audit-log.md) records the same for every change.
