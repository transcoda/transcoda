// The fixture plugin catalog the release highlights install from (take.ts, `--highlights`): a few
// plugins shaped like the official ones (names, groups, settings, Auto-discover, release notes),
// built from generated sources with the SDK, checked by the built server for their manifests,
// signed with a key made for the run and served on localhost. The server under test trusts that
// key as its official catalog's, so nothing on the page says "unsigned". No network.

import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'tsdown';

type NoteType = 'new' | 'improved' | 'fixed' | 'breaking';

interface FixtureVersion {
  version: string;
  notes?: { type: NoteType; text: string }[];
  /** Served as a GitHub release asset url, so "What's new" links to its release page. Never fetched. */
  released?: boolean;
}

interface FixturePlugin {
  name: string;
  title: string;
  description: string;
  versions: FixtureVersion[];
  /** The service's URL field: its example and Auto-discover's ports and Docker names. */
  service: { example: string; port: number; apiKeyHint: string };
  requires?: { product: string; minVersion: string };
  /** A media server's finish node, "Refresh". */
  refresh?: boolean;
}

/** In catalog order; a shot installs from these by name and version. */
const PLUGINS: FixturePlugin[] = [
  {
    name: 'sonarr',
    title: 'Sonarr',
    description:
      'Sonarr plugin: asks Sonarr to rescan a series after Transcoda replaces a file, and reads what Sonarr knows about an episode.',
    versions: [{ version: '1.3.0' }],
    service: { example: 'http://sonarr:8989', port: 8989, apiKeyHint: 'Settings → General' },
    requires: { product: 'sonarr', minVersion: '4.0.0' },
  },
  {
    name: 'emby',
    title: 'Emby',
    description:
      'Emby plugin: asks Emby to rescan a file or the whole library after Transcoda replaces, moves or copies a file.',
    versions: [{ version: '1.0.0' }],
    service: { example: 'http://emby:8096', port: 8096, apiKeyHint: 'Dashboard → API keys' },
    refresh: true,
  },
  {
    name: 'jellyfin',
    title: 'Jellyfin',
    description:
      'Jellyfin plugin: asks Jellyfin to rescan a file or the whole library after Transcoda replaces a file.',
    versions: [
      { version: '1.0.0' },
      {
        version: '1.1.0',
        released: true,
        notes: [
          {
            type: 'improved',
            text: "Transcoda 0.11 and later can find Jellyfin for you: Auto-discover in the plugin's settings looks for it under its usual Docker name and port, including a Jellyfin server that announces itself on the network, and fills in its URL. You still enter the API key yourself.",
          },
          {
            type: 'fixed',
            text: 'The Jellyfin plugin now finds files on a Linux or macOS server whose file or folder name contains a backslash, including a library folder with one in its name.',
          },
        ],
      },
    ],
    service: { example: 'http://jellyfin:8096', port: 8096, apiKeyHint: 'Dashboard → API keys' },
    refresh: true,
  },
  {
    name: 'plex',
    title: 'Plex',
    description:
      'Plex plugin: asks Plex to scan the folder of a file, or its library, after Transcoda replaces, moves or copies a file.',
    versions: [{ version: '1.0.0' }],
    service: { example: 'http://plex:32400', port: 32400, apiKeyHint: 'your Plex token' },
    refresh: true,
  },
];

/** A plugin a shot needs installed, from this catalog. */
export interface PluginInstall {
  name: string;
  version: string;
}

/** A plugin's bundle source: one integration (with Auto-discover), and a Refresh node for a media server. */
function source(p: FixturePlugin, version: string): string {
  const integration = {
    id: p.name,
    title: p.title,
    allowedOrigins: ['$settings.url'],
    discovery: {
      setting: 'url',
      hostnames: [p.name],
      ports: [p.service.port],
      probes: [{ path: '/system/status', json: [{ field: 'product', equals: p.title }] }],
      version: { probe: 0, field: 'version' },
    },
    ...(p.requires ? { requires: p.requires } : {}),
  };
  const refresh = `defineNode({
    type: '${p.name}:refresh',
    version: 1,
    kind: 'finish',
    finishPhase: 'media-server',
    title: 'Refresh',
    description: 'Asks ${p.title} to rescan the file.',
    icon: 'refresh',
    inputs: [{ id: 'file', label: 'File', type: 'file' }],
    outputs: [],
    settings: z.object({}),
    async finish() {
      return { actions: [{ kind: 'plugin', description: 'refresh', required: false }], reason: 'queued' };
    },
    async run() {
      return { ok: true, message: 'refreshed' };
    },
  })`;
  return `import { defineIntegration, defineNode, definePlugin, secret, url } from '@transcoda/sdk';
import { z } from 'zod';

const integration = defineIntegration({
  ...${JSON.stringify(integration)},
  settings: z.object({
    url: url().describe(${JSON.stringify(`${p.title} URL, for example ${p.service.example}`)}),
    apiKey: secret().describe(${JSON.stringify(`API key (${p.service.apiKeyHint})`)}),
  }),
  async test() {
    return { ok: true, message: 'fine' };
  },
});

export default definePlugin({
  name: '${p.name}',
  version: '${version}',
  sdk: '^1',
  integration,
  nodes: [${p.refresh ? refresh : ''}],
});
`;
}

/** The detached signature format the server verifies (apps/server/src/plugins/trust/signature.ts). */
function signature(bytes: Uint8Array, key: KeyObject): string {
  return JSON.stringify({
    schema: 1,
    alg: 'ed25519',
    keyId: 'showcase',
    signature: sign(null, bytes, key).toString('base64'),
  });
}

export interface FixtureCatalog {
  /** The server's environment: this catalog as the official one, its blocklist and key. */
  env: Record<string, string>;
  catalogUrl: string;
  close(): Promise<void>;
}

/**
 * Builds and serves the catalog. `root` is the repository; `work` a folder of its own; `now` what
 * the server's clock reads, for the index's and blocklist's dates.
 */
export async function serveFixtureCatalog(
  root: string,
  work: string,
  now: string,
): Promise<FixtureCatalog> {
  const serverDir = join(root, 'apps/server');
  // Inside apps/server, so the bundles resolve its @transcoda/sdk and zod.
  const sources = join(serverDir, '.local', 'showcase-plugins');
  await rm(sources, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
  await mkdir(sources, { recursive: true });
  await mkdir(work, { recursive: true });

  const files = new Map<string, Buffer>();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const keySpec = `showcase:${spki.subarray(spki.length - 32).toString('hex')}`;

  const server: Server = createServer((req, res) => {
    const body = files.get((req.url ?? '/').split('?')[0] ?? '/');
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
    res.end(body ?? 'not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const put = (path: string, body: Buffer | string, signed = false) => {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
    files.set(path, bytes);
    if (signed) files.set(`${path}.sig`, Buffer.from(signature(bytes, privateKey)));
  };

  const generated = new Date(Date.parse(now) - 3_600_000).toISOString();
  const plugins = [];
  for (const p of PLUGINS) {
    const versions = [];
    for (const v of p.versions) {
      const id = `${p.name}-${v.version}`;
      await writeFile(join(sources, `${id}.ts`), source(p, v.version));
      await build({
        cwd: serverDir,
        config: false,
        entry: { [id]: join(sources, `${id}.ts`) },
        format: 'esm',
        platform: 'node',
        target: 'node26',
        outDir: work,
        clean: false,
        dts: false,
        sourcemap: false,
        logLevel: 'error',
        deps: { alwaysBundle: [/^@transcoda\//, 'zod'] },
        outExtensions: () => ({ js: '.js' }),
      });
      const bundlePath = join(work, `${id}.js`);
      const bundle = await readFile(bundlePath);
      const manifest = await manifestOf(serverDir, bundlePath);
      put(`/${id}.js`, bundle, true);
      put(`/${id}.manifest.json`, JSON.stringify(manifest));
      const tag = `${p.name}-v${v.version}`;
      versions.push({
        version: v.version,
        sdk: manifest.sdk,
        coreTested: [],
        url: v.released
          ? `https://github.com/transcoda/transcoda-plugins/releases/download/${tag}/${id}.js`
          : `${base}/${id}.js`,
        manifestUrl: `${base}/${id}.manifest.json`,
        sha256: createHash('sha256').update(bundle).digest('hex'),
        size: bundle.byteLength,
        attestation: null,
        signature: `${base}/${id}.js.sig`,
        releasedAt: generated,
        network: manifest.network,
        ...(manifest.discovery ? { discovery: manifest.discovery } : {}),
        ...(v.notes ? { notes: v.notes } : {}),
      });
    }
    plugins.push({
      name: p.name,
      title: p.title,
      description: p.description,
      latest: p.versions.at(-1)?.version,
      versions,
    });
  }
  put('/index.json', JSON.stringify({ schema: 1, generated, plugins }), true);
  put('/blocklist.json', JSON.stringify({ schema: 1, generated, entries: [] }), true);

  return {
    catalogUrl: `${base}/index.json`,
    env: {
      TRANSCODA_PLUGIN_CATALOG_URL: `${base}/index.json`,
      TRANSCODA_PLUGIN_BLOCKLIST_URL: `${base}/blocklist.json`,
      TRANSCODA_PLUGIN_CATALOG_KEY: keySpec,
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** The manifest the catalog serves beside a bundle: what the built server's one-shot check reads. */
async function manifestOf(
  serverDir: string,
  bundle: string,
): Promise<Record<string, unknown> & { sdk: string; network: unknown; discovery?: unknown }> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['dist/main.js', '--check-plugin', bundle],
    { cwd: serverDir },
  );
  const r = JSON.parse(stdout) as Record<string, unknown> & { ok: boolean; error?: string };
  if (!r.ok) throw new Error(`${bundle}: ${r.error}`);
  return {
    name: r.name,
    version: r.version,
    sdk: r.sdk as string,
    nodes: r.nodes,
    integration: r.integration,
    triggers: r.triggers,
    hooks: r.hooks,
    network: r.network,
    ...(r.discovery !== undefined ? { discovery: r.discovery } : {}),
  };
}
