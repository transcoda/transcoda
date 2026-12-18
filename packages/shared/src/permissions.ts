import { TOKEN_SCOPES, type TokenScope } from './scopes.ts';

/**
 * Permissions only a person's browser session can use: no token ever carries one, whatever its
 * owner's role. Every procedure and plain HTTP route declares the permission it needs
 * (docs/dev/server-api.md, "Auth").
 */
export const SESSION_PERMISSIONS = [
  'workflows:activate',
  'settings:write',
  'plugins:manage',
  'backups:manage',
  'recycle:manage',
  'users:manage',
] as const;

/** Everything a role can grant: the token scopes, then the session-only permissions. */
export const PERMISSIONS = [...TOKEN_SCOPES, ...SESSION_PERMISSIONS] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

export interface RoleDef {
  label: string;
  /** One line for the person choosing a role. */
  description: string;
  permissions: readonly Permission[];
}

const VIEWER: readonly Permission[] = ['read', 'metrics'];
const OPERATOR: readonly Permission[] = [
  ...VIEWER,
  'plan',
  'jobs:create',
  'jobs:manage',
  'jobs:approve',
];
const EDITOR: readonly Permission[] = [...OPERATOR, 'workflows:write'];

/**
 * The roles, most powerful first. A role is a named set of permissions, nothing more: a new role,
 * or a new permission for an existing one, is an entry here and no guard changes. A user's role
 * is stored by its id (`users.role`); the server reads an id that is not here as `viewer`.
 */
export const ROLES = {
  admin: {
    label: 'Admin',
    description: 'Everything, including users, settings, plugins, activation and backups',
    permissions: PERMISSIONS,
  },
  editor: {
    label: 'Editor',
    description: 'An operator who also creates, edits and duplicates workflows',
    permissions: EDITOR,
  },
  operator: {
    label: 'Operator',
    description:
      'A viewer who also starts runs and dry runs, answers approvals and manages jobs and the queue',
    permissions: OPERATOR,
  },
  viewer: {
    label: 'Viewer',
    description: 'Reads jobs, runs, workflows and metrics',
    permissions: VIEWER,
  },
} as const satisfies Record<string, RoleDef>;

export type RoleId = keyof typeof ROLES;

export const ROLE_IDS = Object.keys(ROLES) as RoleId[];

export function isRoleId(value: unknown): value is RoleId {
  return typeof value === 'string' && Object.hasOwn(ROLES, value);
}

/** The role's permissions; none for an id that is not a role. */
export function permissionsOf(role: string): readonly Permission[] {
  return isRoleId(role) ? ROLES[role].permissions : [];
}

/** The scopes a token of a user with `role` may hold: the role's token-grantable permissions. */
export function tokenScopesOf(role: string): TokenScope[] {
  const granted = permissionsOf(role);
  return TOKEN_SCOPES.filter((s) => granted.includes(s));
}

/**
 * What a refusal says when the caller's role lacks every one of `anyOf`: "Needs an admin" when
 * only the admin role grants any of them, else the permission's name.
 */
export function missingPermissionText(anyOf: readonly Permission[]): string {
  const adminOnly = ROLE_IDS.every(
    (id) => id === 'admin' || !anyOf.some((p) => permissionsOf(id).includes(p)),
  );
  if (adminOnly) return 'Needs an admin';
  const names = anyOf.map((p) => `"${p}"`);
  return names.length === 1
    ? `Needs the ${names[0]} permission`
    : `Needs one of the ${names.join(', ')} permissions`;
}
