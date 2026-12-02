// `node main.js --reset-admin <username> [--make-admin]`: for an admin who can't sign in. Prints a
// fresh one-time password-reset link (an invite link for an account that has no password yet).
// With --make-admin it also enables the account and makes it an admin. Runs beside a running
// server, on the same database; nothing else starts. Documented in docs/users.md.
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ROLES } from '@transcoda/shared';
import { issueUserLink } from '../auth/accounts.ts';
import { AuditService } from '../auth/audit.ts';
import { backupDirOf } from '../db/backup.ts';
import { migrate } from '../db/migrate.ts';
import { migrations } from '../db/migrations/index.ts';
import { closeDatabase, type Database, openDatabase } from '../db/open.ts';
import {
  findAccount,
  findAccountByUsername,
  listAccounts,
  setDisabledAt,
  setRole,
} from '../db/repos/users.ts';
import { ConfigError, loadConfig } from '../platform/config.ts';
import type { Logger } from '../platform/logger.ts';

const USAGE = 'Usage: node /app/server/main.js --reset-admin <username> [--make-admin]';

export interface ResetAdminArgs {
  username: string;
  makeAdmin: boolean;
}

/** The command's arguments, or what is wrong with them. */
export function parseResetAdminArgs(argv: readonly string[]): ResetAdminArgs | { error: string } {
  const at = argv.indexOf('--reset-admin');
  const username = at === -1 ? undefined : argv[at + 1];
  if (username === undefined || username.startsWith('--')) {
    return { error: `--reset-admin needs a user name. ${USAGE}` };
  }
  const known = new Set(['--reset-admin', username, '--make-admin']);
  const unknown = argv.find((a) => !known.has(a));
  if (unknown !== undefined) return { error: `Unknown argument ${unknown}. ${USAGE}` };
  return { username, makeAdmin: argv.includes('--make-admin') };
}

/** What the command printed (stdout, stderr) and its exit code. */
export interface ResetAdminResult {
  code: number;
  out: string[];
  err: string[];
}

/** Records nothing to the console: the command's own output is what the person reads. */
const QUIET: Logger = { info() {}, warn() {}, error() {} };

/**
 * The command's work, on an open database: finds the account, with `makeAdmin` enables it and
 * makes it an admin, then issues a link (replacing any open one) and records `user.reset_via_cli`
 * in the audit log, by Transcoda itself. Never prints anything but the new link's secret.
 */
export function resetAdmin(
  db: Database,
  args: ResetAdminArgs,
  opts: { now: Date; publicUrl: string | null },
): ResetAdminResult {
  const err: string[] = [];
  const found = findAccountByUsername(db, args.username);
  if (!found) {
    const names = listAccounts(db).map((a) => a.user.username);
    return {
      code: 1,
      out: [],
      err: [
        `No account is named "${args.username}".`,
        names.length === 0
          ? 'This server has no accounts yet: open it in a browser to create the first one.'
          : `Accounts: ${names.join(', ')}`,
      ],
    };
  }
  const name = found.user.username;
  if (found.disabledAt !== null && !args.makeAdmin) {
    return {
      code: 1,
      out: [],
      err: [
        `"${name}" is disabled, so a link would not work.`,
        'Run the command again with --make-admin to enable the account and make it an admin.',
      ],
    };
  }
  const restoredAdmin =
    args.makeAdmin && (found.disabledAt !== null || found.user.role !== 'admin');
  const link = db.transaction(() => {
    if (args.makeAdmin) {
      setDisabledAt(db, found.user.id, null);
      setRole(db, found.user.id, 'admin');
    }
    const account = findAccount(db, found.user.id) ?? found;
    return issueUserLink(db, account, null, opts.now);
  })();
  new AuditService({ db, now: () => opts.now, log: QUIET }).record({
    action: 'user.reset_via_cli',
    actor: { kind: 'system', userId: null, name: null, tokenId: null, tokenName: null },
    via: null,
    ip: null,
    target: { kind: 'user', id: found.user.id, name },
    details: { kind: link.kind, restoredAdmin },
  });

  if (!args.makeAdmin && found.user.role !== 'admin') {
    err.push(
      `Note: "${name}" has the ${ROLES[found.user.role].label} role, not Admin. Add --make-admin to make it an admin.`,
    );
  }
  const what = link.kind === 'reset' ? 'Password reset link' : 'Invite link';
  const out = [
    `${what} for "${name}"${restoredAdmin ? ' (now an enabled admin)' : ''}. It works once and expires ${link.expiresAt}.`,
  ];
  if (opts.publicUrl !== null) {
    out.push(`${opts.publicUrl}${link.path}`);
  } else {
    out.push(
      'TRANSCODA_PUBLIC_URL is not set, so the server address is not known here. Open this path on the address you use for Transcoda, for example http://localhost:8080 followed by:',
      link.path,
    );
  }
  out.push('Anyone with the link can set the password: share it only with the account holder.');
  return { code: 0, out, err };
}

/**
 * Refuses to run as root on a database root does not own: files SQLite creates beside it (the
 * write-ahead log) would then belong to root, and the server, running as PUID, could no longer
 * write them. Returns the reason, or null when it may run.
 */
function wrongUser(file: string): string | null {
  const uid = process.getuid?.();
  if (uid !== 0 || !existsSync(file)) return null;
  const owner = statSync(file);
  if (owner.uid === 0) return null;
  return (
    `Run this as the user the server runs as, not as root: ` +
    `docker exec -u ${owner.uid}:${owner.gid} <container> node /app/server/main.js --reset-admin <username>`
  );
}

/** The command from `main.ts`: reads the configuration, opens the database, prints, returns the exit code. */
export function runResetAdmin(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  io: { out(line: string): void; err(line: string): void } = {
    out: (l) => process.stdout.write(`${l}\n`),
    err: (l) => process.stderr.write(`${l}\n`),
  },
): number {
  const args = parseResetAdminArgs(argv);
  if ('error' in args) {
    io.err(args.error);
    return 2;
  }
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(env);
  } catch (e) {
    io.err(`configuration error: ${e instanceof ConfigError ? e.message : String(e)}`);
    return 2;
  }
  const file = join(config.configDir, 'transcoda.sqlite');
  if (!existsSync(file)) {
    io.err(`No database at ${file}. Start the server once and create the first account.`);
    return 1;
  }
  const refusal = wrongUser(file);
  if (refusal !== null) {
    io.err(refusal);
    return 1;
  }
  const db = openDatabase(file);
  try {
    migrate(db, migrations, { backupDir: backupDirOf(config.configDir) });
    const result = resetAdmin(db, args, { now: new Date(), publicUrl: config.publicUrl });
    for (const l of result.out) io.out(l);
    for (const l of result.err) io.err(l);
    return result.code;
  } catch (e) {
    io.err(`reset failed: ${e instanceof Error ? e.message : 'unknown error'}`);
    return 1;
  } finally {
    closeDatabase(db);
  }
}
