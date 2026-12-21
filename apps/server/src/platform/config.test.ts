import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseIsolation, requireIsolationInProduction } from './config.ts';
import {
  OFFICIAL_BLOCKLIST_URL,
  OFFICIAL_CATALOG_URL,
  OFFICIAL_SIGNING_KEYS,
} from './official-plugins.ts';

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig({});
    expect(c.port).toBe(8080);
    expect(c.host).toBe('0.0.0.0');
    expect(c.configDir).toBe('/config');
    expect(c.transcodeDir).toBe('/transcode');
    expect(c.allowedHosts).toEqual([]);
    expect(c.trustedProxies).toEqual([]);
    expect(c.secretKeyHex).toBeNull();
    expect(c.ffmpegPath).toBe('ffmpeg');
    expect(c.webDistDir).toBeNull();
  });

  it('reads the deep health settings', () => {
    const d = loadConfig({});
    expect(d.healthStallHours).toBe(6);
    expect(d.healthMinFreeBytes).toBe(5_000_000_000);
    expect(d.healthMinFreeVariable).toBe('TRANSCODA_HEALTH_MIN_FREE_GB');
    const c = loadConfig({
      TRANSCODA_HEALTH_STALL_HOURS: '0.5',
      TRANSCODA_HEALTH_MIN_FREE_GB: '12',
    });
    expect(c.healthStallHours).toBe(0.5);
    expect(c.healthMinFreeBytes).toBe(12_000_000_000);
  });

  it('reads the minimum free space in SI GB, exact to the byte', () => {
    expect(loadConfig({ TRANSCODA_HEALTH_MIN_FREE_GB: '2.5' }).healthMinFreeBytes).toBe(
      2_500_000_000,
    );
    expect(loadConfig({ TRANSCODA_HEALTH_MIN_FREE_GB: '0.1' }).healthMinFreeBytes).toBe(
      100_000_000,
    );
  });

  it('still reads the older TRANSCODA_HEALTH_MIN_FREE_GIB (binary) when the GB variable is unset', () => {
    const old = loadConfig({ TRANSCODA_HEALTH_MIN_FREE_GIB: '10' });
    expect(old.healthMinFreeBytes).toBe(10 * 2 ** 30);
    expect(old.healthMinFreeVariable).toBe('TRANSCODA_HEALTH_MIN_FREE_GIB');
    const both = loadConfig({
      TRANSCODA_HEALTH_MIN_FREE_GIB: '10',
      TRANSCODA_HEALTH_MIN_FREE_GB: '7',
    });
    expect(both.healthMinFreeBytes).toBe(7_000_000_000);
    expect(both.healthMinFreeVariable).toBe('TRANSCODA_HEALTH_MIN_FREE_GB');
    expect(loadConfig({ TRANSCODA_HEALTH_MIN_FREE_GIB: '' }).healthMinFreeVariable).toBe(
      'TRANSCODA_HEALTH_MIN_FREE_GB',
    );
  });

  it('reads the encode stall guard: 60 minutes by default, 0 turns it off', () => {
    expect(loadConfig({}).encodeStallMinutes).toBe(60);
    expect(loadConfig({ TRANSCODA_ENCODE_STALL_MINUTES: '90' }).encodeStallMinutes).toBe(90);
    expect(loadConfig({ TRANSCODA_ENCODE_STALL_MINUTES: '0' }).encodeStallMinutes).toBe(0);
    for (const value of ['abc', '-5']) {
      expect(() => loadConfig({ TRANSCODA_ENCODE_STALL_MINUTES: value })).toThrow(
        new ConfigError(
          `TRANSCODA_ENCODE_STALL_MINUTES must be 0 (off) or a positive number of minutes, got "${value}"`,
        ),
      );
    }
  });

  it('reads the storage limit for results waiting for approval: 100 GB by default', () => {
    expect(loadConfig({}).approvalMaxBytes).toBe(100_000_000_000);
    expect(loadConfig({ TRANSCODA_APPROVAL_MAX_GB: '2.5' }).approvalMaxBytes).toBe(2_500_000_000);
    for (const value of ['0', 'abc', '-5']) {
      expect(() => loadConfig({ TRANSCODA_APPROVAL_MAX_GB: value })).toThrow(
        new ConfigError(
          `TRANSCODA_APPROVAL_MAX_GB must be a positive number of GB, got "${value}"`,
        ),
      );
    }
  });

  it('reads the plugin fetch budget: 64 MB by default', () => {
    expect(loadConfig({}).pluginFetchBudgetBytes).toBe(64_000_000);
    expect(loadConfig({ TRANSCODA_PLUGIN_FETCH_BUDGET_MB: '256' }).pluginFetchBudgetBytes).toBe(
      256_000_000,
    );
    for (const value of ['0', 'abc', '-5']) {
      expect(() => loadConfig({ TRANSCODA_PLUGIN_FETCH_BUDGET_MB: value })).toThrow(
        new ConfigError(
          `TRANSCODA_PLUGIN_FETCH_BUDGET_MB must be a positive number of MB, got "${value}"`,
        ),
      );
    }
  });

  it('reads the decode memory guard: null (the default) when unset, 0 turns it off', () => {
    expect(loadConfig({}).decodeMemoryBytes).toBeNull();
    expect(loadConfig({ TRANSCODA_DECODE_MEMORY_GB: '' }).decodeMemoryBytes).toBeNull();
    expect(loadConfig({ TRANSCODA_DECODE_MEMORY_GB: '2.5' }).decodeMemoryBytes).toBe(2_500_000_000);
    expect(loadConfig({ TRANSCODA_DECODE_MEMORY_GB: '0' }).decodeMemoryBytes).toBe(0);
    for (const value of ['abc', '-1']) {
      expect(() => loadConfig({ TRANSCODA_DECODE_MEMORY_GB: value })).toThrow(
        new ConfigError(
          `TRANSCODA_DECODE_MEMORY_GB must be 0 (off) or a positive number of GB, got "${value}"`,
        ),
      );
    }
  });

  it('still reads the older TRANSCODA_DECODE_MEMORY_GIB (binary) when the GB variable is unset', () => {
    expect(loadConfig({ TRANSCODA_DECODE_MEMORY_GIB: '2' }).decodeMemoryBytes).toBe(2 * 2 ** 30);
    expect(loadConfig({ TRANSCODA_DECODE_MEMORY_GIB: '0' }).decodeMemoryBytes).toBe(0);
    expect(
      loadConfig({ TRANSCODA_DECODE_MEMORY_GIB: '2', TRANSCODA_DECODE_MEMORY_GB: '3' })
        .decodeMemoryBytes,
    ).toBe(3_000_000_000);
    expect(
      loadConfig({ TRANSCODA_DECODE_MEMORY_GIB: '2', TRANSCODA_DECODE_MEMORY_GB: '' })
        .decodeMemoryBytes,
    ).toBe(2 * 2 ** 30);
    expect(() => loadConfig({ TRANSCODA_DECODE_MEMORY_GIB: 'abc' })).toThrow(
      new ConfigError(
        'TRANSCODA_DECODE_MEMORY_GIB must be 0 (off) or a positive number of GiB, got "abc"',
      ),
    );
  });

  it.each([
    ['TRANSCODA_HEALTH_STALL_HOURS', '0'],
    ['TRANSCODA_HEALTH_STALL_HOURS', 'abc'],
    ['TRANSCODA_HEALTH_STALL_HOURS', '-1'],
    ['TRANSCODA_HEALTH_MIN_FREE_GB', '0'],
    ['TRANSCODA_HEALTH_MIN_FREE_GB', 'abc'],
    ['TRANSCODA_HEALTH_MIN_FREE_GIB', '0'],
    ['TRANSCODA_HEALTH_MIN_FREE_GIB', 'abc'],
  ])('rejects %s=%s', (name, value) => {
    const unit = name.endsWith('HOURS') ? 'hours' : name.endsWith('GIB') ? 'GiB' : 'GB';
    expect(() => loadConfig({ [name]: value })).toThrow(
      new ConfigError(`${name} must be a positive number of ${unit}, got "${value}"`),
    );
  });

  it('TRANSCODA_ERROR_TRACKER_DSN: off when unset or blank; a DSN is read; a bad one stops the start without repeating it', () => {
    expect(loadConfig({}).errorTracker).toBeNull();
    expect(loadConfig({ TRANSCODA_ERROR_TRACKER_DSN: ' ' }).errorTracker).toBeNull();
    expect(
      loadConfig({ TRANSCODA_ERROR_TRACKER_DSN: 'https://abc@tracker.example.net/5' }).errorTracker,
    ).toEqual({
      envelopeUrl: 'https://tracker.example.net/api/5/envelope/',
      publicKey: 'abc',
      host: 'tracker.example.net',
    });
    const bad = () =>
      loadConfig({ TRANSCODA_ERROR_TRACKER_DSN: 'https://abc@tracker.example.net' });
    expect(bad).toThrow(ConfigError);
    expect(bad).toThrow(/^TRANSCODA_ERROR_TRACKER_DSN must be a DSN like/);
    expect(bad).not.toThrow(/abc|tracker\.example/);
  });

  it('TRANSCODA_ERROR_WEBHOOK_URL: off when unset or blank; a URL is read; a bad one stops the start without repeating it', () => {
    expect(loadConfig({}).errorWebhook).toBeNull();
    expect(loadConfig({ TRANSCODA_ERROR_WEBHOOK_URL: ' ' }).errorWebhook).toBeNull();
    expect(
      loadConfig({ TRANSCODA_ERROR_WEBHOOK_URL: 'https://relay.example.net/hook/k3y' })
        .errorWebhook,
    ).toEqual({
      url: 'https://relay.example.net/hook/k3y',
      authorization: null,
      host: 'relay.example.net',
    });
    const bad = () => loadConfig({ TRANSCODA_ERROR_WEBHOOK_URL: 'relay.example.net/hook/k3y' });
    expect(bad).toThrow(ConfigError);
    expect(bad).toThrow(/^TRANSCODA_ERROR_WEBHOOK_URL must be an http or https URL/);
    expect(bad).not.toThrow(/k3y/);
  });

  it('parses allowed hosts trimmed and lowercased', () => {
    const c = loadConfig({ TRANSCODA_ALLOWED_HOSTS: 'Media.Local, nas.lan ' });
    expect(c.allowedHosts).toEqual(['media.local', 'nas.lan']);
  });

  it('reads TRANSCODA_PUBLIC_URL as an origin without a trailing slash', () => {
    expect(loadConfig({}).publicUrl).toBeNull();
    expect(loadConfig({ TRANSCODA_PUBLIC_URL: 'https://t.example.net/' }).publicUrl).toBe(
      'https://t.example.net',
    );
    expect(loadConfig({ TRANSCODA_PUBLIC_URL: 'http://nas.lan:8080' }).publicUrl).toBe(
      'http://nas.lan:8080',
    );
  });

  it.each([
    'ftp://x',
    'https://x/app',
    'not a url',
    'https://x/?q=1',
    'https://x?',
    'https://x/#',
    'https://x/#frag',
    'https:t.example.net',
    'https://u:p@x',
  ])('rejects TRANSCODA_PUBLIC_URL=%s', (value) => {
    expect(() => loadConfig({ TRANSCODA_PUBLIC_URL: value })).toThrow(
      'TRANSCODA_PUBLIC_URL must be an http(s) origin, for example https://transcoda.example.net',
    );
  });

  it('treats a blank TRANSCODA_PUBLIC_URL as unset', () => {
    expect(loadConfig({ TRANSCODA_PUBLIC_URL: '   ' }).publicUrl).toBeNull();
    expect(loadConfig({ TRANSCODA_PUBLIC_URL: '' }).publicUrl).toBeNull();
  });

  it('parses trusted proxies', () => {
    const c = loadConfig({ TRANSCODA_TRUSTED_PROXIES: '10.0.0.0/8, 192.168.1.1/32' });
    expect(c.trustedProxies).toEqual(['10.0.0.0/8', '192.168.1.1/32']);
  });

  it('accepts a 64-hex secret key', () => {
    const key = 'ab'.repeat(32);
    expect(loadConfig({ TRANSCODA_SECRET_KEY: key }).secretKeyHex).toBe(key);
  });

  it('TRANSCODA_BUILD_ID: unset or empty → null; a short id is kept; anything else is refused', () => {
    expect(loadConfig({}).buildId).toBeNull();
    expect(loadConfig({ TRANSCODA_BUILD_ID: ' ' }).buildId).toBeNull();
    expect(loadConfig({ TRANSCODA_BUILD_ID: 'a1b2c3d.20261021' }).buildId).toBe('a1b2c3d.20261021');
    for (const bad of ['has space', 'x'.repeat(65), 'a/b', 'é']) {
      expect(() => loadConfig({ TRANSCODA_BUILD_ID: bad }), bad).toThrow(ConfigError);
    }
  });

  it('rejects a malformed secret key', () => {
    expect(() => loadConfig({ TRANSCODA_SECRET_KEY: 'zz' })).toThrow(ConfigError);
  });

  it('rejects a non-numeric port', () => {
    expect(() => loadConfig({ TRANSCODA_PORT: 'abc' })).toThrow(ConfigError);
  });

  it('defaults ffprobe beside an ffmpeg path with a directory part', () => {
    expect(
      loadConfig({ TRANSCODA_FFMPEG_PATH: '/usr/lib/jellyfin-ffmpeg/ffmpeg' }).ffprobePath,
    ).toBe('/usr/lib/jellyfin-ffmpeg/ffprobe');
    expect(loadConfig({ TRANSCODA_FFMPEG_PATH: 'ffmpeg' }).ffprobePath).toBe('ffprobe');
    expect(loadConfig({}).ffprobePath).toBe('ffprobe');
  });

  it('takes an explicit ffprobe path', () => {
    const c = loadConfig({
      TRANSCODA_FFMPEG_PATH: '/opt/ff/ffmpeg',
      TRANSCODA_FFPROBE_PATH: '/x/ffprobe',
    });
    expect(c.ffprobePath).toBe('/x/ffprobe');
  });

  it('scores VMAF with the main ffmpeg unless a scoring ffmpeg is named', () => {
    expect(loadConfig({}).vmafFfmpegPath).toBe('ffmpeg');
    expect(loadConfig({ TRANSCODA_FFMPEG_PATH: '/opt/ff/ffmpeg' }).vmafFfmpegPath).toBe(
      '/opt/ff/ffmpeg',
    );
    expect(
      loadConfig({
        TRANSCODA_FFMPEG_PATH: '/opt/ff/ffmpeg',
        TRANSCODA_VMAF_FFMPEG_PATH: '/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg',
      }).vmafFfmpegPath,
    ).toBe('/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg');
  });

  it('finds dovi_tool and mkvmerge on the PATH unless their paths are named', () => {
    expect(loadConfig({})).toMatchObject({ doviToolPath: 'dovi_tool', mkvmergePath: 'mkvmerge' });
    expect(
      loadConfig({
        TRANSCODA_DOVI_TOOL_PATH: '/usr/lib/transcoda/dovi_tool',
        TRANSCODA_MKVMERGE_PATH: '/opt/mkv/mkvmerge',
      }),
    ).toMatchObject({
      doviToolPath: '/usr/lib/transcoda/dovi_tool',
      mkvmergePath: '/opt/mkv/mkvmerge',
    });
  });

  it('reads the shaders folder, the image path by default', () => {
    expect(loadConfig({}).shadersDir).toBe('/usr/share/transcoda/shaders');
    expect(loadConfig({ TRANSCODA_SHADERS_DIR: '/opt/shaders' }).shadersDir).toBe('/opt/shaders');
  });

  it('parses output roots', () => {
    expect(loadConfig({}).outputRoots).toEqual([]);
    expect(loadConfig({ TRANSCODA_OUTPUT_ROOTS: '/out, /mnt/x' }).outputRoots).toEqual([
      '/out',
      '/mnt/x',
    ]);
    // Normalised at load (final review M7).
    expect(loadConfig({ TRANSCODA_OUTPUT_ROOTS: '/out/,/mnt/x/../y' }).outputRoots).toEqual([
      '/out',
      '/mnt/y',
    ]);
  });

  it('rejects a relative output root', () => {
    expect(() => loadConfig({ TRANSCODA_OUTPUT_ROOTS: '/out,media/x' })).toThrow(
      new ConfigError('TRANSCODA_OUTPUT_ROOTS entries must be absolute paths'),
    );
  });

  it('parses PUID and PGID', () => {
    const c = loadConfig({ PUID: '1000', PGID: '100' });
    expect(c.puid).toBe(1000);
    expect(c.pgid).toBe(100);
    const unset = loadConfig({});
    expect(unset.puid).toBeNull();
    expect(unset.pgid).toBeNull();
    expect(loadConfig({ PUID: '' }).puid).toBeNull();
  });

  it('rejects a non-integer PUID', () => {
    expect(() => loadConfig({ PUID: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ PGID: '-1' })).toThrow(ConfigError);
  });

  describe('single sign-on', () => {
    const ISSUER = 'https://sso.example.com/realms/home';

    it('is off without an issuer', () => {
      expect(loadConfig({}).oidc).toBeNull();
      expect(loadConfig({ TRANSCODA_OIDC_ISSUER: ' ' }).oidc).toBeNull();
    });

    it('reads the provider, with the default name and scopes', () => {
      expect(
        loadConfig({ TRANSCODA_OIDC_ISSUER: ISSUER, TRANSCODA_OIDC_CLIENT_ID: 'transcoda' }).oidc,
      ).toEqual({
        issuer: ISSUER,
        clientId: 'transcoda',
        clientSecret: null,
        name: 'single sign-on',
        scopes: ['openid', 'profile', 'email'],
        groupsClaim: 'groups',
        roleMap: null,
        autoCreate: false,
        logout: 'local',
        sessionDays: 7,
      });
      const c = loadConfig({
        TRANSCODA_OIDC_ISSUER: ISSUER,
        TRANSCODA_OIDC_CLIENT_ID: 'transcoda',
        TRANSCODA_OIDC_CLIENT_SECRET: 's3cret',
        TRANSCODA_OIDC_NAME: 'Home SSO',
        TRANSCODA_OIDC_SCOPES: 'openid groups',
        TRANSCODA_OIDC_GROUPS_CLAIM: 'roles',
        TRANSCODA_OIDC_ROLE_MAP: 'admin=tc-admins;viewer=everyone',
        TRANSCODA_OIDC_AUTO_CREATE: 'true',
        TRANSCODA_OIDC_LOGOUT: 'idp',
        TRANSCODA_OIDC_SESSION_DAYS: '14',
      }).oidc;
      expect(c).toMatchObject({
        clientSecret: 's3cret',
        name: 'Home SSO',
        scopes: ['openid', 'groups'],
        groupsClaim: 'roles',
        roleMap: { admin: ['tc-admins'], viewer: ['everyone'] },
        autoCreate: true,
        logout: 'idp',
        sessionDays: 14,
      });
    });

    it('stops at start on a bad value, never repeating the secret', () => {
      const base = { TRANSCODA_OIDC_ISSUER: ISSUER, TRANSCODA_OIDC_CLIENT_ID: 'transcoda' };
      expect(() => loadConfig({ TRANSCODA_OIDC_CLIENT_ID: 'x' })).toThrow(
        new ConfigError('TRANSCODA_OIDC_CLIENT_ID needs TRANSCODA_OIDC_ISSUER'),
      );
      expect(() => loadConfig({ TRANSCODA_OIDC_ROLE_MAP: 'admin=a' })).toThrow(
        new ConfigError('TRANSCODA_OIDC_ROLE_MAP needs TRANSCODA_OIDC_ISSUER'),
      );
      expect(() => loadConfig({ ...base, TRANSCODA_OIDC_AUTO_CREATE: 'true' })).toThrow(
        new ConfigError('TRANSCODA_OIDC_AUTO_CREATE needs TRANSCODA_OIDC_ROLE_MAP'),
      );
      expect(() => loadConfig({ TRANSCODA_OIDC_LOGOUT: 'idp' })).toThrow(
        new ConfigError('TRANSCODA_OIDC_LOGOUT needs TRANSCODA_OIDC_ISSUER'),
      );
      expect(() => loadConfig({ TRANSCODA_OIDC_SESSION_DAYS: '3' })).toThrow(
        new ConfigError('TRANSCODA_OIDC_SESSION_DAYS needs TRANSCODA_OIDC_ISSUER'),
      );
      expect(() => loadConfig({ ...base, TRANSCODA_OIDC_LOGOUT: 'provider' })).toThrow(
        new ConfigError('TRANSCODA_OIDC_LOGOUT must be local or idp'),
      );
      expect(() => loadConfig({ ...base, TRANSCODA_OIDC_SESSION_DAYS: '0' })).toThrow(
        /TRANSCODA_OIDC_SESSION_DAYS must be a whole number of days from 1 to 30/,
      );
      expect(() => loadConfig({ TRANSCODA_OIDC_ISSUER: ISSUER })).toThrow(
        new ConfigError('TRANSCODA_OIDC_ISSUER needs TRANSCODA_OIDC_CLIENT_ID'),
      );
      expect(() =>
        loadConfig({ ...base, TRANSCODA_OIDC_ISSUER: 'http://sso.example.com' }),
      ).toThrow(/must use https/);
      expect(() => loadConfig({ ...base, TRANSCODA_OIDC_SCOPES: 'profile email' })).toThrow(
        /must include openid/,
      );
      let message = '';
      try {
        loadConfig({
          ...base,
          TRANSCODA_OIDC_CLIENT_SECRET: 'hunter2-secret',
          TRANSCODA_OIDC_CLIENT_SECRET_FILE: '/run/secrets/oidc',
        });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/not both/);
      expect(message).not.toContain('hunter2');
    });
  });

  describe('plugins', () => {
    it('defaults: the plugins dir under the config dir, the host beside the entry, the official catalog', () => {
      const c = loadConfig({ TRANSCODA_CONFIG_DIR: '/data/cfg' });
      expect(c.pluginsDir).toBe('/data/cfg/plugins');
      expect(c.pluginHostPath.endsWith('/plugin-host.js')).toBe(true);
      expect(c.pluginCatalogUrl).toBe(OFFICIAL_CATALOG_URL);
      expect(c.catalogToken).toBeNull();
      expect(c.devPlugins).toEqual([]);
      expect(c.pluginInspect).toBe(false);
      expect(loadConfig({}).pluginsDir).toBe('/config/plugins');
    });

    it('reads the host path, the catalog url and token, the dev plugins and the inspector', () => {
      const c = loadConfig({
        TRANSCODA_PLUGIN_HOST: '/opt/host.js',
        TRANSCODA_PLUGIN_CATALOG_URL: 'https://example.test/index.json',
        TRANSCODA_CATALOG_TOKEN: 'tok',
        TRANSCODA_DEV_PLUGINS: '/dev/a.js, /dev/b/../c.js',
        TRANSCODA_PLUGIN_INSPECT: '1',
        NODE_ENV: 'development',
      });
      expect(c.pluginHostPath).toBe('/opt/host.js');
      expect(c.pluginCatalogUrl).toBe('https://example.test/index.json');
      expect(c.catalogToken).toBe('tok');
      expect(c.devPlugins).toEqual(['/dev/a.js', '/dev/c.js']);
      expect(c.pluginInspect).toBe(true);
    });

    it('refuses dev plugins and the inspector in production', () => {
      expect(() =>
        loadConfig({ NODE_ENV: 'production', TRANSCODA_DEV_PLUGINS: '/dev/a.js' }),
      ).toThrow(new ConfigError('TRANSCODA_DEV_PLUGINS is not allowed with NODE_ENV=production'));
      expect(() => loadConfig({ NODE_ENV: 'production', TRANSCODA_PLUGIN_INSPECT: '1' })).toThrow(
        new ConfigError('TRANSCODA_PLUGIN_INSPECT is not allowed with NODE_ENV=production'),
      );
      expect(loadConfig({ NODE_ENV: 'production' }).devPlugins).toEqual([]);
    });

    it('reads the plugin development folder, in production too, absolute only', () => {
      expect(loadConfig({}).pluginDevDir).toBeNull();
      expect(
        loadConfig({ NODE_ENV: 'production', TRANSCODA_PLUGIN_DEV_DIR: '/dev/plugins/../bundles' })
          .pluginDevDir,
      ).toBe('/dev/bundles');
      expect(() => loadConfig({ TRANSCODA_PLUGIN_DEV_DIR: 'bundles' })).toThrow(
        new ConfigError('TRANSCODA_PLUGIN_DEV_DIR must be an absolute path'),
      );
    });

    it('validates the catalog url: https only in production, http and file elsewhere, never ftp', () => {
      const url = (v: string, NODE_ENV: string) =>
        loadConfig({ TRANSCODA_PLUGIN_CATALOG_URL: v, NODE_ENV }).pluginCatalogUrl;
      expect(url('https://x.test/i.json', 'production')).toBe('https://x.test/i.json');
      expect(url('http://127.0.0.1:1/i.json', 'development')).toBe('http://127.0.0.1:1/i.json');
      expect(url('file:///tmp/i.json', 'test')).toBe('file:///tmp/i.json');
      expect(() => url('http://x.test/i.json', 'production')).toThrow(
        new ConfigError('TRANSCODA_PLUGIN_CATALOG_URL must be an https url'),
      );
      expect(() => url('file:///tmp/i.json', 'production')).toThrow(ConfigError);
      expect(() => url('ftp://x.test/i', 'development')).toThrow(ConfigError);
      expect(() => url('nope', 'development')).toThrow(
        new ConfigError('TRANSCODA_PLUGIN_CATALOG_URL is not a url'),
      );
    });

    it('TRANSCODA_PLUGIN_CATALOG_KEY: unset pins the official keys, none is unsigned, otherwise parsed', () => {
      expect(loadConfig({}).pluginCatalogKeys).toEqual([...OFFICIAL_SIGNING_KEYS]);
      expect(loadConfig({ NODE_ENV: 'production' }).pluginCatalogKeys).toEqual([
        ...OFFICIAL_SIGNING_KEYS,
      ]);
      expect(loadConfig({ TRANSCODA_PLUGIN_CATALOG_KEY: 'none' }).pluginCatalogKeys).toBeNull();
      expect(() =>
        loadConfig({ NODE_ENV: 'production', TRANSCODA_PLUGIN_CATALOG_KEY: 'none' }),
      ).toThrow(
        new ConfigError(
          'TRANSCODA_PLUGIN_CATALOG_KEY=none is not allowed with NODE_ENV=production',
        ),
      );
      expect(
        loadConfig({ TRANSCODA_PLUGIN_CATALOG_KEY: `dev:${'a'.repeat(64)}` }).pluginCatalogKeys,
      ).toEqual([{ id: 'dev', publicKey: 'a'.repeat(64) }]);
      expect(() => loadConfig({ TRANSCODA_PLUGIN_CATALOG_KEY: 'a:xyz' })).toThrow(
        new ConfigError('TRANSCODA_PLUGIN_CATALOG_KEY: a:xyz: expected <id>:<64 hex>'),
      );
    });

    it('validates the blocklist url like the catalog url, default the official one', () => {
      expect(loadConfig({}).pluginBlocklistUrl).toBe(OFFICIAL_BLOCKLIST_URL);
      expect(() =>
        loadConfig({ NODE_ENV: 'production', TRANSCODA_PLUGIN_BLOCKLIST_URL: 'http://x' }),
      ).toThrow(new ConfigError('TRANSCODA_PLUGIN_BLOCKLIST_URL must be an https url'));
      expect(
        loadConfig({ NODE_ENV: 'development', TRANSCODA_PLUGIN_BLOCKLIST_URL: 'http://x' })
          .pluginBlocklistUrl,
      ).toBe('http://x');
      expect(() => loadConfig({ TRANSCODA_PLUGIN_BLOCKLIST_URL: 'nope' })).toThrow(
        new ConfigError('TRANSCODA_PLUGIN_BLOCKLIST_URL is not a url'),
      );
    });

    it('refuses a relative dev plugin path', () => {
      expect(() => loadConfig({ TRANSCODA_DEV_PLUGINS: '/dev/a.js,plugins/b.js' })).toThrow(
        new ConfigError('TRANSCODA_DEV_PLUGINS entries must be absolute paths'),
      );
    });
  });
});

describe('parseIsolation', () => {
  const parse = (
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = 'linux',
    own: number | null = 1234,
    ownGid: number | null = 4321,
  ) => parseIsolation(env, platform, own, ownGid);

  it('is null when TRANSCODA_PLUGIN_UID is unset or empty', () => {
    expect(parse({})).toBeNull();
    expect(parse({ TRANSCODA_PLUGIN_UID: '' })).toBeNull();
  });

  it('parses ids with the defaults for the run dir and setpriv', () => {
    expect(parse({ TRANSCODA_PLUGIN_UID: '65001', TRANSCODA_PLUGIN_GID: '65001' })).toEqual({
      uid: 65001,
      gid: 65001,
      uidCount: 1,
      runDir: '/run/transcoda/plugins',
      setprivPath: '/usr/bin/setpriv',
    });
    expect(
      parse({
        TRANSCODA_PLUGIN_UID: '70000',
        TRANSCODA_PLUGIN_GID: '70001',
        TRANSCODA_PLUGIN_RUN_DIR: '/tmp/run',
        TRANSCODA_SETPRIV: '/bin/setpriv',
      }),
    ).toEqual({
      uid: 70000,
      gid: 70001,
      uidCount: 1,
      runDir: '/tmp/run',
      setprivPath: '/bin/setpriv',
    });
  });

  it('reads TRANSCODA_PLUGIN_UID_COUNT: one uid per running host from TRANSCODA_PLUGIN_UID on', () => {
    const ids = { TRANSCODA_PLUGIN_UID: '65001', TRANSCODA_PLUGIN_GID: '65001' };
    expect(parse({ ...ids, TRANSCODA_PLUGIN_UID_COUNT: '256' })?.uidCount).toBe(256);
    expect(parse({ ...ids, TRANSCODA_PLUGIN_UID_COUNT: '' })?.uidCount).toBe(1);
    for (const bad of ['0', '-1', 'x', '65537', '1.5']) {
      expect(() => parse({ ...ids, TRANSCODA_PLUGIN_UID_COUNT: bad })).toThrow(
        new ConfigError(`TRANSCODA_PLUGIN_UID_COUNT must be between 1 and 65536, got "${bad}"`),
      );
    }
    expect(() =>
      parse({
        TRANSCODA_PLUGIN_UID: '2147483600',
        TRANSCODA_PLUGIN_GID: '65001',
        TRANSCODA_PLUGIN_UID_COUNT: '100',
      }),
    ).toThrow(
      new ConfigError(
        'TRANSCODA_PLUGIN_UID_COUNT goes past 2147483647 (TRANSCODA_PLUGIN_UID 2147483600 + 100 - 1)',
      ),
    );
    // The server's own uid inside the range: a host could get it and signal the server.
    expect(() => parse({ ...ids, TRANSCODA_PLUGIN_UID_COUNT: '256' }, 'linux', 65100)).toThrow(
      new ConfigError(
        "the server's uid 65100 is in the plugin uid range 65001-65256 (TRANSCODA_PLUGIN_UID, TRANSCODA_PLUGIN_UID_COUNT)",
      ),
    );
    expect(parse({ ...ids, TRANSCODA_PLUGIN_UID_COUNT: '256' }, 'linux', 65257)?.uidCount).toBe(
      256,
    );
  });

  it('refuses each bad input with its exact message (never silently same-uid)', () => {
    expect(() => parse({ TRANSCODA_PLUGIN_UID: '65001' })).toThrow(
      new ConfigError('TRANSCODA_PLUGIN_UID needs TRANSCODA_PLUGIN_GID'),
    );
    expect(() => parse({ TRANSCODA_PLUGIN_UID: 'abc', TRANSCODA_PLUGIN_GID: '1' })).toThrow(
      new ConfigError('TRANSCODA_PLUGIN_UID must be a non-negative integer, got "abc"'),
    );
    expect(() => parse({ TRANSCODA_PLUGIN_UID: '1', TRANSCODA_PLUGIN_GID: '-1' })).toThrow(
      new ConfigError('TRANSCODA_PLUGIN_GID must be a non-negative integer, got "-1"'),
    );
    // Review Focus 4: the plugin uid equals the server's own uid.
    expect(() =>
      parse({ TRANSCODA_PLUGIN_UID: '1234', TRANSCODA_PLUGIN_GID: '65001' }, 'linux', 1234),
    ).toThrow(new ConfigError("TRANSCODA_PLUGIN_UID must differ from the server's uid"));
    // ... or the platform is not Linux.
    expect(() =>
      parse({ TRANSCODA_PLUGIN_UID: '65001', TRANSCODA_PLUGIN_GID: '65001' }, 'darwin'),
    ).toThrow(new ConfigError('TRANSCODA_PLUGIN_UID is only supported on Linux'));
    expect(() =>
      parse({
        TRANSCODA_PLUGIN_UID: '65001',
        TRANSCODA_PLUGIN_GID: '65001',
        TRANSCODA_PLUGIN_RUN_DIR: 'run/x',
      }),
    ).toThrow(new ConfigError('TRANSCODA_PLUGIN_RUN_DIR must be an absolute path'));
  });

  it('refuses a run dir equal to or inside the config dir (cleanRunDir must never reach it)', () => {
    const msg = 'TRANSCODA_PLUGIN_RUN_DIR must not be the config directory or inside it';
    const ids = { TRANSCODA_PLUGIN_UID: '65001', TRANSCODA_PLUGIN_GID: '65001' };
    for (const runDir of ['/config', '/config/', '/config/run', '/config/a/../b', '/x/../config']) {
      expect(() => parse({ ...ids, TRANSCODA_PLUGIN_RUN_DIR: runDir })).toThrow(
        new ConfigError(msg),
      );
    }
    expect(() =>
      parse({ ...ids, TRANSCODA_CONFIG_DIR: '/data/cfg', TRANSCODA_PLUGIN_RUN_DIR: '/data/cfg/p' }),
    ).toThrow(new ConfigError(msg));
    expect(parse({ ...ids, TRANSCODA_PLUGIN_RUN_DIR: '/config2/run' })?.runDir).toBe(
      '/config2/run',
    );
    expect(parse({ ...ids, TRANSCODA_PLUGIN_RUN_DIR: '/run/transcoda/plugins' })?.runDir).toBe(
      '/run/transcoda/plugins',
    );
  });

  it('accepts only ids 1..2147483647 (0 regains caps; 4294967295 is setpriv\'s "unchanged")', () => {
    for (const bad of ['0', '4294967295', '2147483648', '1'.repeat(20)]) {
      expect(() => parse({ TRANSCODA_PLUGIN_UID: bad, TRANSCODA_PLUGIN_GID: '65001' })).toThrow(
        new ConfigError(`TRANSCODA_PLUGIN_UID must be between 1 and 2147483647, got "${bad}"`),
      );
      expect(() => parse({ TRANSCODA_PLUGIN_UID: '65001', TRANSCODA_PLUGIN_GID: bad })).toThrow(
        new ConfigError(`TRANSCODA_PLUGIN_GID must be between 1 and 2147483647, got "${bad}"`),
      );
    }
    expect(parse({ TRANSCODA_PLUGIN_UID: '2147483647', TRANSCODA_PLUGIN_GID: '1' })).toMatchObject({
      uid: 2147483647,
      gid: 1,
    });
  });

  it("refuses the server's own gid", () => {
    expect(() =>
      parse({ TRANSCODA_PLUGIN_UID: '65001', TRANSCODA_PLUGIN_GID: '4321' }, 'linux', 1234, 4321),
    ).toThrow(new ConfigError("TRANSCODA_PLUGIN_GID must differ from the server's group"));
  });

  it('checks the platform before parsing the numbers', () => {
    expect(() => parse({ TRANSCODA_PLUGIN_UID: '0', TRANSCODA_PLUGIN_GID: '0' }, 'darwin')).toThrow(
      new ConfigError('TRANSCODA_PLUGIN_UID is only supported on Linux'),
    );
  });

  it('TRANSCODA_UPDATE_CHECK is on unless "false"; anything else stops the start', () => {
    expect(loadConfig({}).updateCheck).toBe(true);
    expect(loadConfig({ TRANSCODA_UPDATE_CHECK: 'true' }).updateCheck).toBe(true);
    expect(loadConfig({ TRANSCODA_UPDATE_CHECK: 'false' }).updateCheck).toBe(false);
    expect(() => loadConfig({ TRANSCODA_UPDATE_CHECK: 'no' })).toThrow(ConfigError);
  });

  it('TRANSCODA_SCRIPTS is on unless "false"; anything else stops the start', () => {
    expect(loadConfig({}).scripts).toBe(true);
    expect(loadConfig({ TRANSCODA_SCRIPTS: 'true' }).scripts).toBe(true);
    expect(loadConfig({ TRANSCODA_SCRIPTS: 'false' }).scripts).toBe(false);
    expect(() => loadConfig({ TRANSCODA_SCRIPTS: 'off' })).toThrow(
      new ConfigError('TRANSCODA_SCRIPTS must be "true" or "false", got "off"'),
    );
  });

  it('TRANSCODA_SCRIPT_HOST names the script host; it defaults to script-host.js beside the entry', () => {
    expect(loadConfig({ TRANSCODA_SCRIPT_HOST: '/opt/script-host.js' }).scriptHostPath).toBe(
      '/opt/script-host.js',
    );
    expect(loadConfig({}).scriptHostPath).toMatch(/script-host\.js$/);
  });

  it('TRANSCODA_METRICS is on unless "false"; anything else stops the start', () => {
    expect(loadConfig({}).metrics).toBe(true);
    expect(loadConfig({ TRANSCODA_METRICS: '' }).metrics).toBe(true);
    expect(loadConfig({ TRANSCODA_METRICS: 'true' }).metrics).toBe(true);
    expect(loadConfig({ TRANSCODA_METRICS: 'false' }).metrics).toBe(false);
    expect(() => loadConfig({ TRANSCODA_METRICS: 'off' })).toThrow(
      new ConfigError('TRANSCODA_METRICS must be "true" or "false", got "off"'),
    );
  });

  it('TRANSCODA_PLUGIN_ISOLATION accepts only "off" (or nothing)', () => {
    expect(loadConfig({}).pluginIsolationOff).toBe(false);
    expect(loadConfig({ TRANSCODA_PLUGIN_ISOLATION: '' }).pluginIsolationOff).toBe(false);
    expect(loadConfig({ TRANSCODA_PLUGIN_ISOLATION: 'off' }).pluginIsolationOff).toBe(true);
    for (const bad of ['on', 'OFF', 'false', '0']) {
      expect(() => loadConfig({ TRANSCODA_PLUGIN_ISOLATION: bad })).toThrow(
        new ConfigError(`TRANSCODA_PLUGIN_ISOLATION must be "off" or unset, got "${bad}"`),
      );
    }
  });

  it('loadConfig carries it as pluginIsolation (null when unset)', () => {
    expect(loadConfig({}).pluginIsolation).toBeNull();
  });
});

describe('requireIsolationInProduction', () => {
  const iso = { uid: 65001, gid: 65001, runDir: '/run/x', setprivPath: '/usr/bin/setpriv' };
  const base = { ...loadConfig({}), nodeEnv: 'production' as const };
  const text =
    'plugin isolation is off: mount a tmpfs at /run/transcoda (see docs/env.md) or set TRANSCODA_PLUGIN_ISOLATION=off to run plugins as the server user';

  it('refuses production on Linux without isolation, unless it is explicitly off', () => {
    expect(() => requireIsolationInProduction(base, 'linux')).toThrow(new ConfigError(text));
    expect(() =>
      requireIsolationInProduction({ ...base, pluginIsolationOff: true }, 'linux'),
    ).not.toThrow();
  });

  it('is quiet with isolation, outside production and off Linux', () => {
    expect(() =>
      requireIsolationInProduction({ ...base, pluginIsolation: iso }, 'linux'),
    ).not.toThrow();
    expect(() =>
      requireIsolationInProduction({ ...base, nodeEnv: 'development' }, 'linux'),
    ).not.toThrow();
    expect(() => requireIsolationInProduction({ ...base, nodeEnv: 'test' }, 'linux')).not.toThrow();
    expect(() => requireIsolationInProduction(base, 'darwin')).not.toThrow();
  });
});
