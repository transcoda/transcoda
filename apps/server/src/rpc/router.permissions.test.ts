import { describe, expect, it } from 'vitest';
import { type Requirement, requirementsOf } from './middleware.ts';
import { createRouter } from './router.ts';

type Procedure = { '~orpc': { middlewares: readonly unknown[] } };

/** Every procedure of the router by its dotted path (`jobs.approve`). */
function procedures(node: unknown, prefix = ''): [string, Procedure][] {
  if (typeof node !== 'object' || node === null) return [];
  if ('~orpc' in node) return [[prefix, node as Procedure]];
  return Object.entries(node).flatMap(([key, child]) =>
    procedures(child, prefix ? `${prefix}.${key}` : key),
  );
}

/** One requirement as a short line: `public`, `signed-in`, or the permissions, `(human)` for session only. */
function short(r: Requirement): string {
  const human = r.kind !== 'public' && r.humanOnly !== null ? ' (human)' : '';
  if (r.kind === 'permission') return `${r.anyOf.join(' | ')}${human}`;
  return `${r.kind}${human}`;
}

/**
 * The permission map (docs/dev/server-api.md, "Auth"). A new procedure fails the first test until
 * its guard declares what it needs, and this map until it is added here, so a change to who may
 * call what is always a visible line in review.
 */
const EXPECTED: Record<string, string> = {
  'system.health': 'public',
  'system.capabilities': 'read',
  'system.gpuLoad': 'read',
  'system.status': 'metrics',
  'system.update': 'read',
  'system.whatsNew.get': 'read',
  'system.whatsNew.seen': 'signed-in (human)',
  'system.licences': 'read',
  'system.backups.list': 'read',
  'system.backups.create': 'backups:manage (human)',
  'settings.get': 'read',
  'settings.update': 'settings:write (human)',
  'auth.setup': 'public',
  'auth.login': 'public',
  'auth.logout': 'signed-in',
  'auth.me': 'public',
  'auth.changePassword': 'signed-in (human)',
  'auth.linkInfo': 'public',
  'auth.acceptLink': 'public',
  'auth.ssoInvite': 'public',
  'auth.ssoLink': 'signed-in',
  'auth.unlinkSso': 'signed-in (human)',
  'tokens.create': 'signed-in',
  'tokens.list': 'signed-in',
  'tokens.revoke': 'signed-in',
  'audit.list': 'audit:read',
  'users.list': 'users:manage (human)',
  'users.sso': 'users:manage (human)',
  'users.invite': 'users:manage (human)',
  'users.issueLink': 'users:manage (human)',
  'users.setRole': 'users:manage (human)',
  'users.setRoleSource': 'users:manage (human)',
  'users.unlinkSso': 'users:manage (human)',
  'users.disable': 'users:manage (human)',
  'users.enable': 'users:manage (human)',
  'workers.list': 'settings:write (human)',
  'workers.add': 'settings:write (human)',
  'workers.setEnabled': 'settings:write (human)',
  'workers.remove': 'settings:write (human)',
  'nodes.list': 'read',
  'workflows.list': 'read',
  'workflows.get': 'read',
  'workflows.create': 'workflows:write',
  'workflows.save': 'workflows:write',
  'workflows.validate': 'read',
  'workflows.activate': 'workflows:activate (human)',
  'workflows.acceptScripts': 'workflows:scripts (human)',
  'workflows.deactivate': 'workflows:activate (human)',
  'workflows.rename': 'workflows:write',
  'workflows.delete': 'workflows:write',
  'workflows.versions': 'read',
  'workflows.duplicate': 'workflows:write',
  'libraries.list': 'read',
  'libraries.get': 'read',
  'libraries.browse': 'read',
  'libraries.create': 'libraries:write',
  'libraries.update': 'libraries:write',
  'libraries.dismissNotices': 'jobs:manage',
  'libraries.delete': 'libraries:write',
  'libraries.titles': 'read',
  'libraries.seasons': 'read',
  'libraries.files': 'read',
  'libraries.file': 'read',
  'libraries.stats': 'read',
  'libraries.savings': 'read',
  'libraries.estimateSavings': 'jobs:manage',
  'libraries.cancelSavings': 'jobs:manage',
  'jobs.queue': 'jobs:create | plan',
  'jobs.list': 'read',
  'jobs.stats': 'read',
  'jobs.history': 'read',
  'jobs.get': 'read',
  'jobs.log': 'read',
  'jobs.pause': 'jobs:manage',
  'jobs.resume': 'jobs:manage',
  'jobs.cancel': 'jobs:manage',
  'jobs.cancelAll': 'jobs:manage',
  'jobs.retryFailed': 'jobs:manage',
  'jobs.deleteTestOutput': 'jobs:manage (human)',
  'jobs.approve': 'jobs:approve',
  'jobs.reject': 'jobs:approve',
  'jobs.queueFiles': 'jobs:create | plan',
  'jobs.queueFilesPreview': 'jobs:create | plan',
  'queue.status': 'read',
  'queue.pause': 'jobs:manage',
  'queue.resume': 'jobs:manage',
  'runs.list': 'read',
  'runs.get': 'read',
  'runs.processAgain': 'jobs:create (human)',
  'recycle.restore': 'recycle:manage (human)',
  'recycle.list': 'read',
  'recycle.delete': 'recycle:manage (human)',
  'recycle.empty': 'recycle:manage (human)',
  'events.subscribe': 'read',
  'fs.browseDirs': 'libraries:write (human)',
  'plugins.list': 'read',
  'plugins.catalog': 'plugins:manage (human)',
  'plugins.catalogsAdd': 'plugins:manage (human)',
  'plugins.catalogsRemove': 'plugins:manage (human)',
  'plugins.get': 'plugins:manage (human)',
  'plugins.install': 'plugins:manage (human)',
  'plugins.update': 'plugins:manage (human)',
  'plugins.updateCheck': 'plugins:manage (human)',
  'plugins.remove': 'plugins:manage (human)',
  'plugins.enable': 'plugins:manage (human)',
  'plugins.disable': 'plugins:manage (human)',
  'plugins.restart': 'plugins:manage (human)',
  'plugins.settingsGet': 'plugins:manage (human)',
  'plugins.settingsSave': 'plugins:manage (human)',
  'plugins.settingsTest': 'plugins:manage (human)',
  'plugins.testMapping': 'plugins:manage (human)',
  'plugins.discover': 'plugins:manage (human)',
};

describe('the permission every procedure declares', () => {
  const all = procedures(createRouter());

  it('is declared by exactly one guard on every procedure', () => {
    const wrong = all
      .filter(([, p]) => requirementsOf(p).length !== 1)
      .map(([path, p]) => `${path}: ${requirementsOf(p).length} guards`);
    expect(wrong, 'each procedure uses exactly one guard from rpc/middleware.ts').toEqual([]);
  });

  it('matches the permission map', () => {
    const actual = Object.fromEntries(
      all.map(([path, p]) => [path, requirementsOf(p).map(short).join(', ')]),
    );
    expect(actual).toEqual(EXPECTED);
  });
});
