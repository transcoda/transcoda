# Server: API, auth, database, MCP

Today's rules for the server outside the encode engine. The engine is in [engine.md](engine.md), the plugin host in [plugins-host.md](plugins-host.md), the web app in [web-ui.md](web-ui.md), tests in [testing.md](testing.md), code style in [conventions.md](conventions.md), CI and releases in [ci-release.md](ci-release.md).

## Layers

- Packages depend in one direction: `shared <- sdk <- contract <- server/web`. The web app depends on `shared` and `contract` only.
- `scripts/check-deps.ts` (run by `pnpm check-deps` and `pnpm check`) enforces it. It also refuses a relative import from one package into another (`../../server/src/...`).
- `packages/contract` holds every procedure's route, input, output and errors. The server implements it; the web app calls it. Neither side defines an API shape on its own.

## How a procedure flows

1. **Contract.** Add the procedure to its router in `packages/contract/src/routers/<area>.ts` with `oc.route({ method, path, tags, summary }).errors(...).input(...).output(...)`. Schemas go in `packages/contract/src/schemas/<area>.ts`. A new router is added to `contract` in `packages/contract/src/index.ts`. Each router's test beside it (`routers/<area>.test.ts`) pins its keys, some routes and its schemas; `src/index.test.ts` holds the three tests that pin several routers' keys at once, and `routers/testing.ts` reads a procedure's errors and route.
2. **Server.** Implement it in `apps/server/src/rpc/procedures/<area>.ts` as `os.<area>.<name>.use(<guard>).handler(...)`. `os` comes from `rpc/middleware.ts`. Register it in `createRouter()` in `apps/server/src/rpc/router.ts`.
3. **REST and RPC.** Nothing more to do. `rpc/handlers.ts` serves the same router on `/rpc` (browser, oRPC RPC protocol) and `/api/v1` (REST, from the contract's `method` and `path`). The OpenAPI document at `/api/openapi.json` is generated from the contract.
4. **MCP, only if an agent should have it.** Add a tool with `defineTool` (`mcp/tool.ts`) in `apps/server/src/mcp/tools/<group>.ts`, add it to `ALL_TOOLS` in `mcp/tools/index.ts`, and to `EXPECTED_TOOLS` in `mcp/never.test.ts`. Describe it in `docs/mcp.md` (tool count and table; `mcp/mcp-docs.test.ts` checks both and the scopes).
5. **Web.** Call it through `api` from `apps/web/src/api/client.ts` (a typed oRPC client over `/rpc`), usually from a hook in `apps/web/src/hooks/` or a page's own hook.

- Routes that stream a file or plain text are plain Hono routes beside the contract, in `apps/server/src/http/` and mounted in `app/app.ts`: backup download, test output, job log, job poster, `/metrics`, the plugin trigger webhooks (`/api/triggers/:plugin/:trigger`, [plugins-host.md](plugins-host.md#triggers)) and the web UI's error reports (`/api/client-errors`, [below](#web-ui-error-reports)). They are not in the OpenAPI document or the RPC client.
- A GET is a read. Any other method (or none) is a mutation and gets the CSRF check.
- Public operations in the OpenAPI document set `spec: publicSpec` (`packages/contract/src/openapi.ts`). The document's default security is `bearerAuth`.

## Auth

- **Roles and permissions** live in one registry, `packages/shared/src/permissions.ts`. A permission is a token scope (`TOKEN_SCOPES`, `scopes.ts`) or a session-only permission (`SESSION_PERMISSIONS`: `workflows:activate`, `settings:write`, `plugins:manage`, `backups:manage`, `recycle:manage`, `users:manage`). A role (`ROLES`: admin, editor, operator, viewer) is a label and a set of permissions. A new role, or a new permission for a role, is a registry entry; no guard changes. User docs: [users.md](../users.md).
- `users.role` holds the role id (migration `0032_user_roles.ts`, no CHECK); the first account is an admin, a new row defaults to viewer, and an id the registry no longer knows reads as viewer (`db/repos/users.ts`). `users.disabled_at` set: the account signs in no more and its sessions and tokens stop at once (`findUserById` and `findUserByUsername` skip it). `user_identities (user_id, provider, subject)` says how an account signs in: `local` (its password, subject the user id) today; OIDC (#238) adds a provider. Login needs a `local` identity.
- The caller's permissions (`AuthContext.permissions`): a session gets its role's; a token gets its **effective scopes**, its own scopes that its owner's role grants now (`TokenService.authenticate`), so a lowered role narrows existing tokens at once. `tokens.list` returns each token's `effectiveScopes` beside its stored `scopes`; the API tokens page shows a stored scope that is not in effect struck through. `tokens.create` refuses a scope beyond the owner's role (`FORBIDDEN`, "Your role can't give a token ..."); the web offers only `tokenScopesOf(role)`.
- Every procedure uses exactly one guard from `rpc/middleware.ts`, and the guard declares what it needs (`Requirement`). `rpc/router.permissions.test.ts` walks the router and fails on a procedure without one; its `EXPECTED` map is the permission map, so a change to who may call what is a line in review.
  - `requirePermission(p)` / `requireAnyPermission(...)`: a session whose role grants it, or a token whose effective scopes hold it.
  - `requireHumanPermission(p, refusal)`: a person's session whose role grants it; every API token gets `FORBIDDEN` with the refusal text, whatever its scopes. Used for activation (`requireHumanSession`, `workflows:activate`, "Activation is a UI action"), settings changes, backups, plugin management, folder browsing (`libraries:write`), restore and recycle deletes, process again (`jobs:create`) and deleting a test output (`jobs:manage`). Approving or rejecting a waiting result is not one of them: it takes `jobs:approve` from a session or a token.
  - `requireHumanSessionWith(refusal)`: any signed-in person's session, about their own account (password change, release notes seen); tokens get `FORBIDDEN`.
  - `requireSession`: any signed-in person's session (sign out, token management); a token is `UNAUTHORIZED`.
  - `requireSameOrigin`: setup and login, which have no session yet. `publicProcedure`: public on purpose (`auth.me`, `system.health`).
- Deleting an active workflow stops its real runs as deactivating does, so `workflows.delete` needs `workflows:write` and, for an active workflow, `workflows:activate` from a session (`WorkflowService.delete`'s `mayDeactivate`). Anyone else gets `FORBIDDEN`, "This workflow is active. Deactivate it first, or ask an admin".
- A long-lived request checks its caller again: the event stream (`events.subscribe`) calls `currentPermissions` (`rpc/recheck.ts`) on every heartbeat and ends once the session or token no longer grants `read` (session ended, token revoked or expired, account disabled). It slides no session and records no token use (`SessionService.ownerOf`, `TokenService.recheck`).
- A refusal says what is missing: "Needs an admin" when only admins have it, else `Needs the "<permission>" permission` (`missingPermissionText`); a token gets `The token needs the "<scope>" scope`. The web shows the message as it is.
- Plain HTTP routes (`http/`) export a `RouteRule` (permission, session-only refusal, same-origin) and check it with `guardRoute` (`http/route-guard.ts`). `http/route-guard.routes.test.ts` fails on a mounted plain route without one. The trigger webhooks check their token's effective scopes themselves (`TRIGGER_RULE`).
- Who did what: a run (`runs.created_by_token_id`) and a workflow version (`workflow_versions.created_by_token_id`) keep the API token they came through beside the user id; an Approval answer is kept on the job (`jobs.approval_answer`, `approval_at`, `approval_by`, `approval_token_id`, migration `0033_actor_tokens.ts`) and the trace says "approved by <name> via token '<name>'". Outputs name them as an `Actor` (`ActorSchema`: user id and current name, token id and name), built by `actorFor` (`db/repos/actors.ts`).
- `resolveAuth` (`http/auth-context.ts`) resolves the caller once per request. A `Bearer` header is authoritative: an invalid bearer is unauthenticated and the cookie is not used.
- Sessions (`auth/sessions.ts`): cookie `tcd_session`, 30 days, sliding (renewed at most once an hour). `app/app.ts` re-sends or clears the cookie unless the procedure set it.
- CSRF (`auth/csrf.ts`): cookie mutations need an allowed Origin/Referer (or none plus `Sec-Fetch-Site: same-origin|none`) and the session-bound `X-CSRF-Token`. Bearer requests are exempt.
- Tokens (`auth/tokens.ts`): prefix `tcd_`, stored hashed. Scopes are `TOKEN_SCOPES` in `packages/shared/src/scopes.ts`. Scopes are exact and never imply each other. `metrics` unlocks only `/metrics` and `system.status`. Unknown scopes are dropped on read.
- Host check (`auth/host-check.ts`, in `app/app.ts`): `/api`, `/rpc`, `/mcp` and `/metrics` answer 403 `HOST_NOT_ALLOWED` for a host that is not allowed. Allowed: the hosts recorded at setup, `TRANSCODA_ALLOWED_HOSTS`, and `localhost`, `127.0.0.1`, `::1`. The check is skipped until the first user exists.
- Proxies (`auth/request-info.ts`): `X-Forwarded-For`, `-Proto` and `-Host` are honoured only from a peer in `TRANSCODA_TRUSTED_PROXIES`.
- Login rate limit (`auth/rate-limit.ts`): in memory, keyed by client IP and by user name, 5 failures a minute, then growing lockouts up to 15 minutes. `RATE_LIMITED` carries `retryAfterSeconds`.
- The secret key (`auth/secret-key.ts`) comes from `TRANSCODA_SECRET_KEY` or `<config>/secret.key`. It signs CSRF tokens and encrypts plugin secrets.

## Errors

- Every error code is defined once in `errorDefs` (`packages/contract/src/errors.ts`). A procedure lists the codes it can raise with `pickErrors(...)`, `authedErrors` or `mutationErrors`.
- A handler throws `errors.CODE({ message, data })`. Map service exceptions to a defined code (for example `KindMismatchError` to `KIND_MISMATCH`). Add a new code rather than throw a generic one.
- `BAD_REQUEST` is left to oRPC for input that fails the schema. Do not throw it for domain failures.
- Defined errors are encoded by oRPC: `{ defined, code, status, message, data }` on REST, wrapped as `{ json, meta }` on `/rpc`. The host check and the 413 body limit (2 MB, `MAX_BODY_BYTES`) build the same shape by hand.
- An unexpected error is a 500. `rpc/handlers.ts` logs it once with the procedure path and the error name and message, never the input. `app.onError` answers `{ error: 'INTERNAL' }`.

## Database

- SQLite through better-sqlite3 (`db/open.ts`): WAL, `foreign_keys = ON`, `busy_timeout` 5 s. `durably()` commits with `synchronous = FULL` for writes that must survive power loss.
- SQL lives in repositories, `apps/server/src/db/repos/*.ts`. Services and procedures call them. IDs are `crypto.randomUUID()`; times are ISO-8601 UTC strings.
- Migrations:
  - One file per migration in `db/migrations/`, named `NNNN_snake_case.ts`, numbered 1..N with no gaps, exporting a `Migration` with a matching `version` and `name`.
  - Register it in order in `db/migrations/index.ts`, and give it its own `NNNN_snake_case.test.ts`. `db/migrate.conventions.test.ts` checks all of this.
  - Write frozen SQL: literal names and values, no imports of application constants, so the file never changes after it ships. Never edit a shipped migration; write a new one.
  - Keep data. A table rebuild sets `foreignKeys: 'off'`; `migrate()` then refuses to commit while `foreign_key_check` reports a violation.
- `app/bootstrap.ts` runs `migrate()` at start. A schema newer than the build refuses to start (`SchemaTooNewError`) and names the backup to restore.
- Backups (`db/backup.ts`, `db/build-backup.ts`): a `VACUUM INTO` copy in `<config>/backups` before migrations, when the build changes, and on "Back up now" (`system.backups.create`, session only). Five are kept per reason. Restore steps are in `docs/env.md`.

## Settings and environment variables

- **Database settings** are things a person changes in the UI without a restart. Keys and defaults are `SETTING_KEYS` and `SETTING_DEFAULTS` in `db/repos/settings.ts`. `settings.ts` reads them; a row that fails its schema reads as the default. `settings.update` is session only, allow-lists its fields in `SettingsUpdateInputSchema` and records `settings.changed` in the audit log with the new values. No MCP tool reads or changes settings.
- **Environment variables** are deployment facts that need a restart. They are parsed only in `loadConfig()` (`apps/server/src/platform/config.ts`) into `Config`, with a `ConfigError` for a bad value. Document each in a table row in `docs/env.md`; `config.docs.test.ts` compares the rows with the variables `config.ts` reads.
- The Settings page shows some variables read-only (`source.kind: 'env'`) with their effective values from `Config`. The service learns which variables are set by name only (`transcodaEnvNames` in `app/deps.ts`), and `settings.get` never returns a secret.

## Workflows and activation

- `WorkflowService` (`workflows/service.ts`) owns workflows: list, get, save, validate (`workflows/validate/validate.ts`, its checks in the files beside it), node upgrades (`workflows/upgrade.ts`). `upgradeAll()` runs at start.
- A save always creates a new version. It never changes which version runs for real.
- Only `setActiveVersion` and `clearActiveVersion` (`db/repos/workflows.ts`) write the active version. `workflows.activate` and `deactivate` are human-only and need `workflows:activate` (`requireHumanSession`, refusal "Activation is a UI action").
- Webhook URLs are redacted in every output (`rpc/redact.ts`). A redacted URL sent back keeps the stored one.
- Script node code has its own gate on create and save, `workflows:scripts`, compared byte for byte with the base version (`rpc/script-gate.ts`), and activation refuses code no admin accepted (`SCRIPTS_NOT_ACCEPTED`, `workflows.acceptScripts`): [scripts.md](scripts.md).

## MCP server

- `/mcp` (`mcp/handler.ts`): stateless Streamable HTTP on `@modelcontextprotocol/sdk`, bearer tokens only. Cookies are never read. The host check, Origin check and body limit apply.
- Tools call the router in process (`ToolContext.api`), so scopes, validation, redaction and error codes are the REST ones. A tool adds input shapes, text and structured output only.
- A token sees only the tools its scopes allow (`toolsFor`). A hidden tool answers "not found".
- Never, and tested in `mcp/never.test.ts`: no tool activates, deactivates or queues a real run (`dry_run` always sends `dryRun: true`); no tool reads a secret or settings; no auth, token or events tool. A `metrics` token sees no tool (`mcp/tool.metrics-scope.test.ts`).
- Logging: one `mcp tool call` line per call with tool, token id, ok and code. Never arguments or results.
- Text Transcoda did not write (plugin titles, reasons, answers, problems and state reasons; file names; the ffmpeg log with the file's tags) is named as data in `mcp/instructions.ts` and in the descriptions of the tools and fields that carry it (`OUTSIDE_TEXT` in `mcp/tool.ts`). A text answer puts a plugin's words through `quoted()`, a JSON string on one line, and `get_job` marks each node with `source`. A new tool that returns such text does the same ([plugins-threat-model.md](plugins-threat-model.md), B12).

## Audit log

- One append-only table, `audit_log` (migration `0031_audit_log.ts`): time, action, the actor (kind, user id and name, token id and name, copied in so an entry outlives them), how the call came in (`session`, `api`, `mcp`), the client IP (`clientIp`, so behind a trusted proxy the forwarded one), the target (kind, id, name) and a small JSON `details`. A trigger refuses every `UPDATE`; only the retention prune deletes.
- Script node code: a save that adds, changes or removes it records `workflow.script_changed` with the node ids, and accepting code records `workflow.scripts_accepted` ([scripts.md](scripts.md)).
- The actions are `AUDIT_ACTIONS` in `packages/shared/src/audit.ts`, `<area>.<what happened>`, grouped by area. A new action goes there in its area's group; the web page's words for it (`AUDIT_ACTION_WORDS` in `apps/web/src/settings/audit-words.ts`) are keyed by the list, so the type check asks for them.
- Everything is written through `AuditService.record` (`auth/audit.ts`, `deps.audit`), which also logs each entry as one `audit` line (no details) and never fails the action: a write that fails is a warning. A procedure records with `recordAudit(context, action, { target, details })` from `rpc/audit.ts` after the change succeeded; it finds the actor, `via` and IP from the context. Sign-in and setup pass the account as `actor`. An MCP call carries `via: 'mcp'` on its `ServerContext` (`mcp/handler.ts`). A token's first use is recorded by `TokenService.authenticate`, which every bearer path calls with where it was used (`TokenUse`).
- Never a secret in an entry: no password, token, secret setting value or webhook URL. A plugin settings save records the names of the fields that changed (`changedFields`, comparing the stored, sealed values). A URL is kept as scheme, host and path (`urlForAudit`). A failed sign-in names the account only when it exists. A media file name only where the action is about that file (approve, reject, restore, delete from the recycle folder).
- Reading: `audit.list` (`GET /audit`), `audit:read` (admins; a token needs the scope), its own permission; the `list_audit_log` MCP tool. Entries older than `audit.retentionDays` (default 180) are pruned at start and with the 10-minute maintenance in `app/bootstrap.ts`.

## Metrics

- `METRICS` in `apps/server/src/metrics/catalog.ts` lists every metric `/metrics` serves. Labels come from small fixed sets only: never a path, job id or message.
- `metrics/service.ts` builds one snapshot (cached 5 s) from `db/repos/metrics.ts` and in-memory state; `metrics/exposition.ts` renders it. `system.status` serves the same snapshot as JSON.
- `metrics/catalog.sync.test.ts` checks that `docs/metrics.md` lists every metric with its type and labels in catalog order, and that `examples/grafana/transcoda-dashboard.json` queries only served metrics.
- `TRANSCODA_METRICS=false` turns `/metrics` and `system.status` off.

## Web UI error reports

- `POST /api/client-errors` (`http/client-errors/client-errors.ts`): the web UI's error reports ([web-ui.md](web-ui.md#error-reports)). Not in the contract: sendBeacon posts a `text/plain` body and cannot set a header.
- Auth: a browser session only; no session is 401, an API token 403 whatever its scopes. The cookie-mutation rules apply, with the CSRF token in the body (`csrf`) instead of `X-CSRF-Token`: a cross-site Origin or `Sec-Fetch-Site: cross-site` is 403 `CSRF_FAILED`, and so is a wrong token. The host check applies (`/api/*`).
- Limits: the body is at most 64 kB (`CLIENT_ERRORS_MAX_BYTES`, 413), JSON (400 otherwise) and valid against `ClientErrorBatchSchema` (`@transcoda/shared`, 400): 1 to 20 events, each `{ kind, route, version, name, message, stack, count }` with no other field, `kind` one of `CLIENT_ERROR_KINDS`, `count` 1 to 1000, every string bounded.
- Parsing scrubs every event again with the browser's rules (`scrubMessage`, `scrubFrame`, `scrubRoute`, `scrubVersion`), so a hand-made request logs nothing the browser would not have sent: a route that is not one of the web UI's `ROUTE_PATTERNS` is `<unknown>`, a frame is kept only as a script path on this server.
- Each event adds its `count` to `transcoda_client_errors_total{kind}` and is logged at warn as `{ msg: 'client_error', kind, route, version, name, message, count, stack }`. Frames on the build's own bundles (`/assets/*.js`) are resolved with the source maps beside them (`http/client-errors/source-maps.ts`), so `stack` names `src/…` files and lines; a tab running an older build keeps its bundle positions. At most 60 lines a minute across all tabs (`CLIENT_ERROR_LOG_LIMIT`); the first one over says `client_error throttled` and the metric still counts the rest. No report is stored, and nothing is sent anywhere unless `TRANSCODA_ERROR_TRACKER_DSN` or `TRANSCODA_ERROR_WEBHOOK_URL` is set (next point).
- Sinks (`http/client-errors/sink.ts`): where a logged report goes besides the log, each off unless its environment variable is set. A sink gets exactly the log line's fields (`ClientErrorReport`), only for lines the throttle lets through, and must not make the request wait. `HttpDelivery` is the shared transport: one POST per call (it resolves `true` when the far end answered 2xx), 5 s timeout, no retry, redirects not followed, the first failure logged (then silence until one succeeds, which is logged too), and a 429 pauses posting for its `Retry-After`. There are two. `sentry.ts` (`TRANSCODA_ERROR_TRACKER_DSN`, parsed in `platform/error-tracker.ts`): a Sentry envelope built by hand, posted to `<dsn host>/api/<project>/envelope/` with the key in `X-Sentry-Auth`; GlitchTip takes the same. The event carries no user, IP, request or server name, and its `platform` is `other` because Sentry may fill in the sender's IP for `javascript`. `webhook.ts` (`TRANSCODA_ERROR_WEBHOOK_URL`, parsed in `platform/error-webhook.ts`, a `user:password@` sent as Basic auth) posts one JSON event per error group, not per report: `opened` for a group's first report, then at most one `recurred` a day (`RECURRED_EVERY_MS`) with the counts since, and at most 10 new groups an hour (`OPENED_LIMIT_PER_HOUR`). The group key is the first 16 hex characters of a sha256 over kind, route, name, message and the top frame without line, column or bundle hash (`errorGroupKey`). Groups whose `opened` the webhook took (2xx) are kept in `client_error_groups` (key, counts, times; no text) so a restart opens none again; a failed post keeps nothing, and the group's next report tries again. The payload shape is documented in [metrics.md](../metrics.md#the-payload); `ERROR_WEBHOOK_SCHEMA` goes up only when a field changes meaning or goes away. Either sink logs its host only, never the DSN or URL. A further sink is another `ClientErrorSink` in `createSinks()` (`client-errors.ts`).
- Source maps: the web build writes them with `sourcemap: 'hidden'` (no `sourceMappingURL` comment) and `http/static.ts` answers any `*.map` path with 404, so they ship in the image but are never served.

## Logging

- Log through the `Logger` from `apps/server/src/platform/logger.ts` (JSON lines in production, plain text otherwise). It is the only server file allowed to use `console`.
- Pass `{ msg, ...fields }`. Never log a secret, token, webhook URL, request body or procedure input.
- The web UI's error reports are one `client_error` line each, already scrubbed (see [above](#web-ui-error-reports)).
