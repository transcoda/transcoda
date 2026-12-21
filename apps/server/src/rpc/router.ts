import type { Router as ContractRouter } from '@orpc/server';
import type { contract } from '@transcoda/contract';
import type { ServerContext } from './context.ts';
import { os } from './middleware.ts';
import * as audit from './procedures/audit.ts';
import * as auth from './procedures/auth.ts';
import * as events from './procedures/events.ts';
import * as fs from './procedures/fs.ts';
import * as jobs from './procedures/jobs.ts';
import * as libraries from './procedures/libraries.ts';
import * as nodes from './procedures/nodes.ts';
import * as plugins from './procedures/plugins.ts';
import * as queue from './procedures/queue.ts';
import * as recycle from './procedures/recycle.ts';
import * as runs from './procedures/runs.ts';
import * as settings from './procedures/settings.ts';
import * as system from './procedures/system.ts';
import * as tokens from './procedures/tokens.ts';
import * as users from './procedures/users.ts';
import * as workers from './procedures/workers.ts';
import * as workflows from './procedures/workflows.ts';

/**
 * The router as the contract types it. Named rather than inferred: the inferred type of the whole
 * router is past what the compiler will write out (TS7056); `os.router` still checks every
 * procedure against the contract.
 */
export type Router = ContractRouter<typeof contract, ServerContext>;

export function createRouter(): Router {
  return os.router({
    system: {
      health: system.health,
      capabilities: system.capabilities,
      gpuLoad: system.gpuLoad,
      status: system.status,
      update: system.update,
      whatsNew: { get: system.whatsNew, seen: system.whatsNewSeen },
      licences: system.licences,
      backups: {
        list: system.backupsList,
        create: system.backupsCreate,
      },
    },
    settings: {
      get: settings.get,
      update: settings.update,
    },
    auth: {
      setup: auth.setup,
      login: auth.login,
      logout: auth.logout,
      me: auth.me,
      changePassword: auth.changePassword,
      linkInfo: auth.linkInfo,
      acceptLink: auth.acceptLink,
      ssoInvite: auth.ssoInvite,
      ssoLink: auth.ssoLink,
      unlinkSso: auth.unlinkSso,
    },
    tokens: {
      create: tokens.create,
      list: tokens.list,
      revoke: tokens.revoke,
    },
    audit: {
      list: audit.list,
    },
    users: {
      list: users.list,
      sso: users.sso,
      invite: users.invite,
      issueLink: users.issueLink,
      setRole: users.setRole,
      setRoleSource: users.setRoleSource,
      unlinkSso: users.unlinkSso,
      disable: users.disable,
      enable: users.enable,
    },
    workers: {
      list: workers.list,
      add: workers.add,
      setEnabled: workers.setEnabled,
      remove: workers.remove,
    },
    nodes: {
      list: nodes.list,
    },
    workflows: {
      list: workflows.list,
      get: workflows.get,
      create: workflows.create,
      save: workflows.save,
      validate: workflows.validate,
      activate: workflows.activate,
      acceptScripts: workflows.acceptScripts,
      deactivate: workflows.deactivate,
      rename: workflows.rename,
      delete: workflows.remove,
      versions: workflows.versions,
      duplicate: workflows.duplicate,
    },
    libraries: {
      list: libraries.list,
      get: libraries.get,
      browse: libraries.browse,
      create: libraries.create,
      update: libraries.update,
      dismissNotices: libraries.dismissNotices,
      delete: libraries.remove,
      titles: libraries.titles,
      seasons: libraries.seasons,
      files: libraries.files,
      file: libraries.file,
      stats: libraries.stats,
      savings: libraries.savings,
      estimateSavings: libraries.estimateSavings,
      cancelSavings: libraries.cancelSavings,
    },
    jobs: {
      queue: jobs.queue,
      list: jobs.list,
      stats: jobs.stats,
      history: jobs.history,
      get: jobs.get,
      log: jobs.log,
      pause: jobs.pause,
      resume: jobs.resume,
      cancel: jobs.cancel,
      cancelAll: jobs.cancelAll,
      retryFailed: jobs.retryFailed,
      deleteTestOutput: jobs.deleteTestOutput,
      approve: jobs.approve,
      reject: jobs.reject,
      queueFiles: jobs.queueFiles,
      queueFilesPreview: jobs.queueFilesPreview,
    },
    queue: {
      status: queue.get,
      pause: queue.pause,
      resume: queue.resume,
    },
    runs: {
      list: runs.list,
      get: runs.get,
      processAgain: runs.processAgain,
    },
    recycle: {
      restore: recycle.restore,
      list: recycle.list,
      delete: recycle.remove,
      empty: recycle.empty,
    },
    events: {
      subscribe: events.subscribe,
    },
    fs: {
      browseDirs: fs.browseDirs,
    },
    plugins: {
      list: plugins.list,
      catalog: plugins.catalog,
      catalogsAdd: plugins.catalogsAdd,
      catalogsRemove: plugins.catalogsRemove,
      get: plugins.get,
      install: plugins.install,
      update: plugins.update,
      updateCheck: plugins.updateCheck,
      remove: plugins.remove,
      enable: plugins.enable,
      disable: plugins.disable,
      restart: plugins.restart,
      settingsGet: plugins.settingsGet,
      settingsSave: plugins.settingsSave,
      settingsTest: plugins.settingsTest,
      testMapping: plugins.testMapping,
      discover: plugins.discover,
    },
  });
}
