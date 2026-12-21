import type { Settings, SsoSettings } from '@transcoda/contract';

const env = <T>(variable: string, value: T, set = false) => ({ value, variable, set });

/** Single sign-on not set up: no TRANSCODA_OIDC_* variable, the defaults. */
export const SSO_OFF: SsoSettings = {
  status: 'off',
  issuer: env('TRANSCODA_OIDC_ISSUER', null),
  clientId: env('TRANSCODA_OIDC_CLIENT_ID', null),
  clientSecret: env('TRANSCODA_OIDC_CLIENT_SECRET', false),
  name: env('TRANSCODA_OIDC_NAME', 'single sign-on'),
  scopes: env('TRANSCODA_OIDC_SCOPES', ['openid', 'profile', 'email']),
  groupsClaim: env('TRANSCODA_OIDC_GROUPS_CLAIM', 'groups'),
  roleMap: env('TRANSCODA_OIDC_ROLE_MAP', null),
  autoCreate: env('TRANSCODA_OIDC_AUTO_CREATE', false),
  logout: env('TRANSCODA_OIDC_LOGOUT', 'local'),
  sessionDays: env('TRANSCODA_OIDC_SESSION_DAYS', 7),
};

/** Single sign-on set up through Example SSO, signing out there too, roles from groups. */
export const SSO_ON: SsoSettings = {
  status: 'on',
  issuer: env('TRANSCODA_OIDC_ISSUER', 'https://sso.example.com/realms/home', true),
  clientId: env('TRANSCODA_OIDC_CLIENT_ID', 'transcoda', true),
  clientSecret: env('TRANSCODA_OIDC_CLIENT_SECRET_FILE', true, true),
  name: env('TRANSCODA_OIDC_NAME', 'Example SSO', true),
  scopes: env('TRANSCODA_OIDC_SCOPES', ['openid', 'profile', 'email', 'groups'], true),
  groupsClaim: env('TRANSCODA_OIDC_GROUPS_CLAIM', 'groups'),
  roleMap: env(
    'TRANSCODA_OIDC_ROLE_MAP',
    [
      { role: 'admin', groups: ['tc-admins'] },
      { role: 'viewer', groups: ['everyone', 'family'] },
    ],
    true,
  ),
  autoCreate: env('TRANSCODA_OIDC_AUTO_CREATE', true, true),
  logout: env('TRANSCODA_OIDC_LOGOUT', 'idp', true),
  sessionDays: env('TRANSCODA_OIDC_SESSION_DAYS', 7),
};

/** A `settings.get` answer for the section tests: defaults everywhere, nothing set by env. */
export function settingsFixture(): Settings {
  return {
    general: {
      serverName: { value: null, default: null, source: { kind: 'default' } },
      theme: { value: 'system', default: 'system', source: { kind: 'default' } },
      publicUrl: { value: null, variable: 'TRANSCODA_PUBLIC_URL', set: false },
      allowedHosts: [
        { host: 'localhost', source: { kind: 'built-in' } },
        { host: 'nas.lan', source: { kind: 'setup' } },
        { host: 'media.example', source: { kind: 'env', variable: 'TRANSCODA_ALLOWED_HOSTS' } },
      ],
    },
    queue: {
      paused: false,
      lanes: [
        { id: 'encode', label: 'Encode' },
        { id: 'quick', label: 'Quick' },
      ],
      stallHours: { value: 6, variable: 'TRANSCODA_HEALTH_STALL_HOURS', set: false },
      minFreeBytes: { value: 10_000_000_000, variable: 'TRANSCODA_HEALTH_MIN_FREE_GB', set: true },
      testEncodeKeepHours: { value: 2, default: 2, source: { kind: 'default' } },
      encodeDevice: { value: 'auto', default: 'auto', source: { kind: 'default' } },
      encodeDevices: [
        { id: 'auto', label: 'Auto', missing: false },
        { id: 'cpu', label: 'CPU only', missing: false },
        { id: 'nvidia:0', label: 'GPU 0 · NVIDIA GeForce RTX 3060', missing: false },
      ],
      gpuOrder: { value: [], default: [], source: { kind: 'default' } },
      gpus: [],
      pinnedVendorWorkflows: [],
    },
    recycle: {
      retentionDays: { value: 7, default: 7, source: { kind: 'default' } },
      maxFreePercent: { value: 25, default: 25, source: { kind: 'default' } },
      usage: { files: 41, bytes: 12_300_000_000 },
    },
    plugins: {
      callTimeoutMs: { value: 30_000, default: 30_000, source: { kind: 'default' } },
      finishRunTimeoutMs: { value: 600_000, source: { kind: 'default' } },
      isolation: { mode: 'separate-user', variable: 'TRANSCODA_PLUGIN_ISOLATION' },
      devMode: { value: false, default: false, source: { kind: 'default' } },
      devDir: { value: null, variable: 'TRANSCODA_PLUGIN_DEV_DIR', set: false },
    },
    audit: { retentionDays: { value: 180, default: 180, source: { kind: 'default' } } },
    users: {
      linkDays: { value: 7, default: 7, source: { kind: 'default' } },
      sso: SSO_OFF,
    },
    about: { version: '1.4.0', node: '26.13.1' },
  };
}
