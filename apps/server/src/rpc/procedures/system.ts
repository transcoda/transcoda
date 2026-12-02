import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { type LicencesOutput, ThirdPartyFileSchema } from '@transcoda/contract';
import { DEVICE_PROFILE_IDS, DEVICE_PROFILES } from '@transcoda/shared';
import {
  backupDatabase,
  backupDirOf,
  describeBackups,
  KEEP_BACKUPS,
  pruneBackups,
} from '../../db/backup.ts';
import { schemaVersion } from '../../db/migrate.ts';
import { markWhatsNewSeen, whatsNewFor } from '../../system/whats-new.ts';
import type { AppDeps } from '../context.ts';
import {
  os,
  publicProcedure,
  requireHumanPermission,
  requireHumanSessionWith,
  requirePermission,
} from '../middleware.ts';

const deviceProfiles = DEVICE_PROFILE_IDS.map((id) => ({ id, name: DEVICE_PROFILES[id].name }));

export const health = os.system.health
  .use(publicProcedure)
  .handler(async ({ input, context, errors }) => {
    const version = context.deps.version;
    if (input?.deep === undefined) return { status: 'ok' as const, version };
    const checks = await context.deps.health.deep();
    if (Object.values(checks).some((c) => c === 'fail')) {
      throw errors.UNHEALTHY({ data: { status: 'fail', version, checks } });
    }
    return { status: 'ok' as const, version, checks };
  });

export const capabilities = os.system.capabilities
  .use(requirePermission('read'))
  .handler(({ context }) => ({ ...context.deps.capabilities(), deviceProfiles }));

export const gpuLoad = os.system.gpuLoad
  .use(requirePermission('read'))
  .handler(({ context }) => context.deps.gpuLoad.snapshot());

export const status = os.system.status
  .use(({ context, next, errors }) => {
    // Off with TRANSCODA_METRICS=false: answered before auth, like a route that does not exist.
    if (!context.deps.config.metrics) throw errors.NOT_FOUND();
    return next();
  })
  .use(requirePermission('metrics'))
  .handler(({ context }) => context.deps.metrics.status());

export const update = os.system.update
  .use(requirePermission('read'))
  .handler(({ context }) => context.deps.appUpdate.status());

export const whatsNew = os.system.whatsNew.get
  .use(requirePermission('read'))
  .handler(({ context }) =>
    whatsNewFor(context.deps.db, context.auth.user.id, context.deps.version),
  );

// Which notes a person has seen is their own UI state: a session only, never an API token.
export const whatsNewSeen = os.system.whatsNew.seen
  .use(requireHumanSessionWith('Release notes are marked seen in the UI'))
  .handler(({ context }) =>
    markWhatsNewSeen(context.deps.db, context.auth.user.id, context.deps.version),
  );

// Parsed once per app: the file is part of the build. A missing or unreadable file is not
// remembered, so `pnpm licences` during development is picked up without a restart.
const licenceCache = new WeakMap<AppDeps, LicencesOutput>();

async function loadLicences(deps: AppDeps): Promise<LicencesOutput> {
  const cached = licenceCache.get(deps);
  if (cached) return cached;
  let raw: string;
  try {
    raw = await readFile(deps.thirdPartyFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { available: false };
    throw err;
  }
  let result: LicencesOutput;
  try {
    result = { ...ThirdPartyFileSchema.parse(JSON.parse(raw)), available: true };
  } catch {
    deps.log.warn({
      msg: 'third-party list is unreadable; licenses are not shown',
      file: 'third-party.json',
    });
    return { available: false };
  }
  licenceCache.set(deps, result);
  return result;
}

export const licences = os.system.licences
  .use(requirePermission('read'))
  .handler(({ context }) => loadLicences(context.deps));

export const backupsList = os.system.backups.list
  .use(requirePermission('read'))
  .handler(({ context }) => ({
    backups: describeBackups(backupDirOf(context.deps.config.configDir)),
    keep: KEEP_BACKUPS,
  }));

/** "Back up now" at most once per this many ms (a double click or a script loop fills the disk). */
const MANUAL_BACKUP_INTERVAL_MS = 30_000;
const lastManualBackup = new WeakMap<AppDeps, number>();

// Taking a backup is a person's job, like changing a setting: never an API token, never MCP.
export const backupsCreate = os.system.backups.create
  .use(requireHumanPermission('backups:manage', 'Backups are taken in the UI'))
  .handler(({ context, errors }) => {
    const { db, config, now, log } = context.deps;
    const at = now();
    const last = lastManualBackup.get(context.deps);
    if (last !== undefined && at.getTime() - last < MANUAL_BACKUP_INTERVAL_MS) {
      const wait = Math.ceil((last + MANUAL_BACKUP_INTERVAL_MS - at.getTime()) / 1000);
      throw errors.RATE_LIMITED({
        message: `A backup was taken moments ago; try again in ${wait} s`,
        data: { retryAfterSeconds: wait },
      });
    }
    const dir = backupDirOf(config.configDir);
    const file = backupDatabase(db, dir, at, schemaVersion(db), 'manual');
    lastManualBackup.set(context.deps, at.getTime());
    pruneBackups(dir, KEEP_BACKUPS);
    log.info(`Backed up database to ${file} (Back up now)`);
    const name = basename(file);
    const entry = describeBackups(dir).find((b) => b.name === name);
    if (!entry) throw new Error('backup vanished right after it was written');
    return entry;
  });
