import { describe, expect, it } from 'vitest';
import {
  isPermission,
  isRoleId,
  missingPermissionText,
  PERMISSIONS,
  permissionsOf,
  ROLE_IDS,
  ROLES,
  SESSION_PERMISSIONS,
  tokenScopesOf,
} from './permissions.ts';
import { TOKEN_SCOPES } from './scopes.ts';

describe('roles and permissions', () => {
  it('lists every token scope, then the session-only permissions, each once', () => {
    expect(PERMISSIONS).toEqual([...TOKEN_SCOPES, ...SESSION_PERMISSIONS]);
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });

  it('has the four roles, most powerful first', () => {
    expect(ROLE_IDS).toEqual(['admin', 'editor', 'operator', 'viewer']);
    expect(ROLE_IDS.map((id) => ROLES[id].label)).toEqual([
      'Admin',
      'Editor',
      'Operator',
      'Viewer',
    ]);
  });

  it('gives the admin everything and each role what the one below it has, plus its own', () => {
    expect(permissionsOf('admin')).toEqual(PERMISSIONS);
    expect(permissionsOf('viewer')).toEqual(['read', 'metrics']);
    expect(permissionsOf('operator')).toEqual([
      'read',
      'metrics',
      'plan',
      'jobs:create',
      'jobs:manage',
      'jobs:approve',
    ]);
    expect(permissionsOf('editor')).toEqual([...permissionsOf('operator'), 'workflows:write']);
  });

  it('keeps script code, libraries, the audit log and every session-only permission with admins', () => {
    const adminOnly = PERMISSIONS.filter((p) =>
      ROLE_IDS.every((id) => id === 'admin' || !permissionsOf(id).includes(p)),
    );
    expect(adminOnly).toEqual([
      'workflows:scripts',
      'libraries:write',
      'audit:read',
      ...SESSION_PERMISSIONS,
    ]);
  });

  it('grants nothing for an unknown role, and only known ids are roles', () => {
    expect(permissionsOf('owner')).toEqual([]);
    expect(permissionsOf('toString')).toEqual([]);
    expect(isRoleId('viewer')).toBe(true);
    expect(isRoleId('toString')).toBe(false);
    expect(isPermission('jobs:approve')).toBe(true);
    expect(isPermission('admin')).toBe(false);
  });

  it('lets a token hold only the token scopes its role grants', () => {
    expect(tokenScopesOf('admin')).toEqual([...TOKEN_SCOPES]);
    expect(tokenScopesOf('viewer')).toEqual(['read', 'metrics']);
    expect(tokenScopesOf('editor')).toContain('workflows:write');
    expect(tokenScopesOf('editor')).not.toContain('libraries:write');
    expect(tokenScopesOf('nobody')).toEqual([]);
  });

  it('says "Needs an admin" for what only admins have, else names the permission', () => {
    expect(missingPermissionText(['settings:write'])).toBe('Needs an admin');
    expect(missingPermissionText(['libraries:write', 'settings:write'])).toBe('Needs an admin');
    expect(missingPermissionText(['jobs:approve'])).toBe('Needs the "jobs:approve" permission');
    expect(missingPermissionText(['jobs:create', 'plan'])).toBe(
      'Needs one of the "jobs:create", "plan" permissions',
    );
  });
});
