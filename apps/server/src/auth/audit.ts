import type {
  AuditActor,
  AuditDetailValue,
  AuditListInput,
  AuditListOutput,
  AuditTarget,
  AuditVia,
} from '@transcoda/contract';
import {
  AUDIT_RETENTION_DAYS_DEFAULT,
  AUDIT_RETENTION_DAYS_MAX,
  AUDIT_RETENTION_DAYS_MIN,
  type AuditAction,
} from '@transcoda/shared';
import { z } from 'zod';
import type { Database } from '../db/open.ts';
import {
  insertAuditEntry,
  listAuditActors,
  listAuditEntries,
  pruneAuditEntries,
} from '../db/repos/audit.ts';
import { getSettingOr, SETTING_DEFAULTS, SETTING_KEYS } from '../db/repos/settings.ts';
import type { Logger } from '../platform/logger.ts';

/** One thing to record; the service adds the time. */
export interface AuditEvent {
  action: AuditAction;
  actor: AuditActor;
  via: AuditVia | null;
  ip: string | null;
  target?: AuditTarget | null;
  /** Small facts about the change. Never a secret: a changed secret is named, never its value. */
  details?: Record<string, AuditDetailValue>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const RetentionSchema = z
  .number()
  .int()
  .min(AUDIT_RETENTION_DAYS_MIN)
  .max(AUDIT_RETENTION_DAYS_MAX);

/** A person's actor (a session, or a sign-in): their id and user name at the time. */
export function userActor(user: { id: string; username: string }): AuditActor {
  return { kind: 'user', userId: user.id, name: user.username, tokenId: null, tokenName: null };
}

/** An API token's actor: the token and the user it acts for. */
export function tokenActor(
  user: { id: string; username: string },
  token: { id: string; name: string | null },
): AuditActor {
  return {
    kind: 'token',
    userId: user.id,
    name: user.username,
    tokenId: token.id,
    tokenName: token.name,
  };
}

/**
 * The audit log (docs/dev/server-api.md, "Audit log"): one append-only record of who changed what,
 * when and from where. Every entry goes through `record`, which also writes it as one structured
 * `audit` log line for people who ship logs elsewhere. Recording never fails the action it
 * describes: a write that fails is logged and the action goes on.
 */
export class AuditService {
  constructor(
    private readonly deps: {
      db: Database;
      now: () => Date;
      log: Logger;
    },
  ) {}

  record(event: AuditEvent): void {
    const at = this.deps.now().toISOString();
    const target = event.target ?? null;
    const details = event.details ?? {};
    try {
      insertAuditEntry(this.deps.db, {
        at,
        action: event.action,
        actor: event.actor,
        via: event.via,
        ip: event.ip,
        target,
        details,
      });
    } catch (err) {
      this.deps.log.warn({
        msg: 'audit entry not stored',
        action: event.action,
        error: err instanceof Error ? err.message : 'unknown error',
      });
    }
    this.deps.log.info({
      msg: 'audit',
      action: event.action,
      actor: event.actor.kind,
      ...(event.actor.name !== null && { user: event.actor.name }),
      ...(event.actor.tokenName !== null && { token: event.actor.tokenName }),
      ...(event.via !== null && { via: event.via }),
      ...(event.ip !== null && { ip: event.ip }),
      ...(target !== null && {
        target: target.kind,
        ...(target.id !== null && { targetId: target.id }),
        ...(target.name !== null && { targetName: target.name }),
      }),
    });
  }

  /** Days an entry is kept: `audit.retentionDays`, or the default when unset or not valid. */
  retentionDays(): number {
    try {
      return getSettingOr(
        this.deps.db,
        SETTING_KEYS.auditRetentionDays,
        RetentionSchema,
        SETTING_DEFAULTS.auditRetentionDays,
      );
    } catch {
      return AUDIT_RETENTION_DAYS_DEFAULT;
    }
  }

  list(input: AuditListInput): AuditListOutput {
    const page = listAuditEntries(this.deps.db, input);
    return {
      ...page,
      actors: listAuditActors(this.deps.db),
      retentionDays: this.retentionDays(),
    };
  }

  /** Removes entries older than the retention; logs how many when any. Never throws. */
  prune(): number {
    try {
      const cutoff = new Date(this.deps.now().getTime() - this.retentionDays() * DAY_MS);
      const removed = pruneAuditEntries(this.deps.db, cutoff);
      if (removed > 0) this.deps.log.info({ msg: 'audit log pruned', removed });
      return removed;
    } catch (err) {
      this.deps.log.warn({
        msg: 'audit log prune failed',
        error: err instanceof Error ? err.message : 'unknown error',
      });
      return 0;
    }
  }
}
