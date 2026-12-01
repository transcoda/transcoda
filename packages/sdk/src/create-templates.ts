// The starter `create` writes: one plugin project per template, with its build, tests, a CI
// release workflow and an AGENTS.md. Kept as text here so the published SDK carries it.

/** The SDK's package name, as the starter imports it (not an import of this package itself). */
const SDK = '@transcoda/sdk';

export const TEMPLATES = ['notify', 'media-server', 'condition'] as const;
export type Template = (typeof TEMPLATES)[number];

export const TEMPLATE_TEXT: Record<Template, string> = {
  notify: 'a finish step that posts a message to a webhook when a job is done',
  'media-server': 'a finish step that asks a media server to rescan the folder of the new file',
  condition: 'a condition node that branches on the size of the file',
};

/** Tool versions the starter pins (the ones this SDK is built and tested with). */
const TOOLS = {
  tsdown: '0.23.7',
  typescript: '7.0.2',
  vitest: '5.1.1',
  zod: '4.6.7',
  typesNode: '26.6.6',
};

/** `my-plugin` → `My plugin`. */
function titleOf(name: string): string {
  const words = name.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function packageJson(name: string, template: Template, sdkVersion: string): string {
  return `${JSON.stringify(
    {
      name: `transcoda-plugin-${name}`,
      private: true,
      type: 'module',
      version: '0.1.0',
      description: `Transcoda plugin: ${TEMPLATE_TEXT[template]}.`,
      transcoda: { sdk: '^1' },
      scripts: {
        build: 'tsdown',
        dev: 'transcoda-plugin dev',
        lint: 'transcoda-plugin lint',
        test: 'vitest run',
        typecheck: 'tsc --noEmit',
      },
      devDependencies: {
        [SDK]: `^${sdkVersion}`,
        '@types/node': TOOLS.typesNode,
        tsdown: TOOLS.tsdown,
        typescript: TOOLS.typescript,
        vitest: TOOLS.vitest,
        zod: TOOLS.zod,
      },
    },
    null,
    2,
  )}\n`;
}

const TSCONFIG = `{
  "compilerOptions": {
    "target": "es2024",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "strict": true,
    "noEmit": true,
    "resolveJsonModule": true,
    "allowImportingTsExtensions": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src", "tsdown.config.ts"]
}
`;

// One self-contained ESM file, dist/<name>-<version>.js, with every dependency inlined: Transcoda
// runs the bundle alone, never npm-installs it.
const TSDOWN_CONFIG = `import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const name = 'NAME';

export default defineConfig({
  entry: { [\`\${name}-\${pkg.version}\`]: 'src/index.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  dts: false,
  sourcemap: false,
  // Inline everything but Node's own modules: a plugin bundle has no dependencies at run time.
  deps: { alwaysBundle: [/^(?!node:)/], onlyBundle: false },
  outExtensions: () => ({ js: '.js' }),
});
`;

const GITIGNORE = `node_modules/
dist/
`;

function readme(name: string, template: Template): string {
  return `# ${titleOf(name)}

A [Transcoda](https://transcoda.app) plugin: ${TEMPLATE_TEXT[template]}.

\`\`\`sh
npm install
npm test
npm run build      # dist/${name}-0.1.0.js
npm run lint       # checks the bundle the way Transcoda and the plugin review will
\`\`\`

## Trying it in Transcoda

1. Start Transcoda with \`TRANSCODA_PLUGIN_DEV_DIR\` set to the folder that holds this project (or to its \`dist\` folder).
2. In Transcoda, open **Settings → Plugins** and turn on **Developer mode**.
3. Run \`npm run dev -- --to <folder>\` (or set \`TRANSCODA_PLUGIN_DEV_DIR\` in your shell too): every save rebuilds the bundle, lints it and copies it into the folder, and Transcoda reloads the plugin within a second or two. If the project itself sits in the folder, nothing is copied: Transcoda reads \`dist/\`. Add \`--server <url> --token <token>\` (an API token with the \`read\` scope) to see whether Transcoda loaded it, or why not.

The plugin shows on the Plugins page marked **Development**. It runs in the same sandbox as any plugin, but it is unsigned: turn developer mode off when you are done.

## Releasing

Push a tag \`v<version>\` (matching \`package.json\`). The workflow in \`.github/workflows/release.yml\` tests, builds, lints and attaches \`${name}-<version>.js\` and its \`.sha256\` to a GitHub release, ready to list in a catalog. The author guide: https://github.com/transcoda/transcoda/blob/main/docs/plugin-sdk.md
`;
}

function agents(name: string): string {
  return `# Agent instructions

This is a Transcoda plugin, built with \`@transcoda/sdk\`. The author guide is https://github.com/transcoda/transcoda/blob/main/docs/plugin-sdk.md and the API reference is the SDK's README.

- The plugin is \`src/index.ts\`: \`definePlugin({ name: '${name}', ... })\` as the default export. Every node type starts with \`${name}:\`.
- Plugins do the thinking, Transcoda does the file work. Never read, write or delete media files, never start programs, never open sockets: the sandbox refuses all of it. The network is reachable only through \`ctx.plugin.fetch\`, and only the origins the integration's \`allowedOrigins\` declare.
- No dynamic code: no \`eval\`, \`new Function\` or \`vm\`.
- Secrets live only in the integration settings (\`secret()\`), never in node settings, logs or error messages.
- When you change a node's settings, bump its \`version\` and add a migration: saved workflows must keep working.
- A condition answers on the ports \`pass\` and \`else\` (shown as Yes and No); title it as a question.
- Test with Vitest and \`@transcoda/sdk/testing\` (\`fakeHookContext\`, \`fakePluginContext\`, \`runDecide\`, \`runFinishRun\`). Nothing needs a network or Transcoda.
- Done means \`npm run typecheck\`, \`npm test\`, \`npm run build\` and \`npm run lint\` pass.
`;
}

const RELEASE_WORKFLOW = `name: release

on:
  push:
    tags: ['v*']

permissions:
  contents: write

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - name: Check the tag against package.json
        run: test "v$(node -p "require('./package.json').version")" = "\${GITHUB_REF_NAME}"
      - run: npm run typecheck
      - run: npm test
      - run: npm run build
      - run: npm run lint
      - name: Checksum
        run: cd dist && for f in *.js; do sha256sum "$f" | cut -d' ' -f1 > "$f.sha256"; done
      - name: GitHub release
        env:
          GH_TOKEN: \${{ github.token }}
        run: gh release create "\${GITHUB_REF_NAME}" dist/*.js dist/*.js.sha256 --title "\${GITHUB_REF_NAME}" --generate-notes
`;

function notifySource(name: string): Record<string, string> {
  return {
    'src/integration.ts': `import { defineIntegration, fetchErrorKind, secret, url } from '${SDK}';
import { z } from 'zod';

export const integration = defineIntegration({
  id: '${name}',
  title: '${titleOf(name)}',
  settings: z.object({
    webhookUrl: url().describe('Webhook URL, for example https://hooks.example.com/transcoda'),
    token: secret().optional().describe('Bearer token, if the webhook needs one'),
  }),
  allowedOrigins: ['$settings.webhookUrl'],
  async test(ctx) {
    try {
      const res = await ctx.fetch({ url: String(ctx.settings.webhookUrl), method: 'HEAD' });
      return res.status < 500
        ? { ok: true, message: \`The webhook answered \${res.status}\` }
        : { ok: false, kind: 'other', message: \`The webhook answered \${res.status}\` };
    } catch (error) {
      const kind = fetchErrorKind(error);
      if (kind !== null) return { ok: false, kind: 'unreachable', message: \`Unreachable: \${kind}\` };
      throw error;
    }
  },
});
`,
    'src/notify.ts': `import { defineNode, type FinishRunResult, fetchErrorKind } from '${SDK}';
import { z } from 'zod';

export const notify = defineNode({
  type: '${name}:notify',
  version: 1,
  kind: 'finish',
  finishPhase: 'notify',
  title: 'Notify (${titleOf(name)})',
  description: 'Posts a message to the webhook when a job is done.',
  icon: 'bell',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [],
  settings: z.object({
    onlyProblems: z.boolean().default(false).describe('Only when the job needs attention'),
  }),
  async finish() {
    return {
      actions: [{ kind: 'plugin', description: 'post to the webhook', required: false }],
      reason: 'notify after the write',
    };
  },
  async run(ctx, settings): Promise<FinishRunResult> {
    if (settings.onlyProblems && ctx.problemsSoFar.length === 0) {
      return { ok: true, message: 'no problems; nothing sent' };
    }
    const token = ctx.plugin.settings.token;
    try {
      const res = await ctx.plugin.fetch({
        url: String(ctx.plugin.settings.webhookUrl),
        method: 'POST',
        body: {
          workflow: ctx.workflowName,
          file: ctx.newPath,
          outcome: ctx.outcome,
          beforeBytes: ctx.beforeBytes,
          afterBytes: ctx.afterBytes,
          problems: ctx.problemsSoFar,
          job: ctx.jobUrl,
        },
        accept: 'none',
        ...(typeof token === 'string' && token !== '' ? { auth: { bearer: token } } : {}),
      });
      if (res.status >= 200 && res.status < 300) return { ok: true, message: 'sent' };
      return { ok: false, message: \`the webhook answered \${res.status}\`, retryable: false };
    } catch (error) {
      const kind = fetchErrorKind(error);
      if (kind !== null) {
        return { ok: false, message: \`webhook unreachable: \${kind}\`, retryable: kind === 'timeout' };
      }
      throw error;
    }
  },
});
`,
    'src/index.ts': `import { definePlugin } from '${SDK}';
import pkg from '../package.json' with { type: 'json' };
import { integration } from './integration.ts';
import { notify } from './notify.ts';

export default definePlugin({
  name: '${name}',
  version: pkg.version,
  sdk: pkg.transcoda.sdk,
  integration,
  nodes: [notify],
});
`,
    'src/notify.test.ts': `import { fakeHookContext, fakePluginContext, runFinishRun } from '${SDK}/testing';
import { describe, expect, it } from 'vitest';
import { notify } from './notify.ts';

const run = (plugin: ReturnType<typeof fakePluginContext>, problems: string[] = []) =>
  runFinishRun(
    notify,
    {
      ...fakeHookContext({ plugin }),
      originalPath: '/media/a.mkv',
      newPath: '/media/a.mkv',
      replacedTo: 'recycle',
      beforeBytes: 2000,
      afterBytes: 1000,
      outcome: 'replaced',
      containerChanged: false,
      problemsSoFar: problems,
      jobUrl: null,
      workflowName: 'Shrink',
    },
    {},
  );

describe('notify', () => {
  it('posts the job to the webhook', async () => {
    const plugin = fakePluginContext({
      settings: { webhookUrl: 'https://hooks.example.com/t' },
      responses: [{ match: { url: 'https://hooks.example.com/t', method: 'POST' }, status: 204 }],
    });
    expect(await run(plugin)).toEqual({ ok: true, message: 'sent' });
    expect(plugin.calls[0]?.body).toMatchObject({ workflow: 'Shrink', file: '/media/a.mkv' });
  });

  it('says when the webhook cannot be reached', async () => {
    const plugin = fakePluginContext({ settings: { webhookUrl: 'https://hooks.example.com/t' } });
    expect(await run(plugin)).toMatchObject({ ok: false, retryable: false });
  });
});
`,
  };
}

function mediaServerSource(name: string): Record<string, string> {
  return {
    'src/integration.ts': `import { defineIntegration, fetchErrorKind, pathMappings, secret, url } from '${SDK}';
import { z } from 'zod';

export const integration = defineIntegration({
  id: '${name}',
  title: '${titleOf(name)}',
  settings: z.object({
    url: url().describe('Server URL, for example http://media-server:8096'),
    apiKey: secret().describe('API key'),
    pathMappings: pathMappings(),
  }),
  allowedOrigins: ['$settings.url'],
  async test(ctx) {
    try {
      const res = await ctx.fetch({
        url: \`\${String(ctx.settings.url).replace(/\\/$/, '')}/health\`,
        auth: { header: { name: 'x-api-key', value: String(ctx.settings.apiKey) } },
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, kind: 'unauthorized', message: 'The server rejected the API key' };
      }
      return res.status === 200
        ? { ok: true, message: 'The server is reachable' }
        : { ok: false, kind: 'other', message: \`The server answered \${res.status}\` };
    } catch (error) {
      const kind = fetchErrorKind(error);
      if (kind !== null) return { ok: false, kind: 'unreachable', message: \`Unreachable: \${kind}\` };
      throw error;
    }
  },
});
`,
    'src/rescan.ts': `import { defineNode, type FinishRunResult, fetchErrorKind } from '${SDK}';
import { z } from 'zod';

/** The folder of a file, as the media server sees it. */
export function folderOf(path: string): string {
  const at = path.lastIndexOf('/');
  return at <= 0 ? '/' : path.slice(0, at);
}

export const rescan = defineNode({
  type: '${name}:rescan',
  version: 1,
  kind: 'finish',
  finishPhase: 'media-server',
  title: 'Rescan (${titleOf(name)})',
  description: 'Asks the media server to rescan the folder of the new file.',
  icon: 'refresh',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [],
  settings: z.object({}),
  async finish() {
    return {
      actions: [{ kind: 'plugin', description: 'rescan the folder', required: false }],
      reason: 'rescan after the write',
    };
  },
  async run(ctx): Promise<FinishRunResult> {
    const folder = folderOf(ctx.plugin.paths.toRemote(ctx.newPath));
    try {
      const res = await ctx.plugin.fetch({
        url: \`\${String(ctx.plugin.settings.url).replace(/\\/$/, '')}/library/refresh\`,
        method: 'POST',
        body: { path: folder },
        auth: { header: { name: 'x-api-key', value: String(ctx.plugin.settings.apiKey) } },
        accept: 'none',
      });
      if (res.status >= 200 && res.status < 300) return { ok: true, message: \`rescanning \${folder}\` };
      return { ok: false, message: \`the server answered \${res.status}\`, retryable: res.status >= 500 };
    } catch (error) {
      const kind = fetchErrorKind(error);
      if (kind !== null) {
        return { ok: false, message: \`server unreachable: \${kind}\`, retryable: kind === 'timeout' };
      }
      throw error;
    }
  },
});
`,
    'src/index.ts': `import { definePlugin } from '${SDK}';
import pkg from '../package.json' with { type: 'json' };
import { integration } from './integration.ts';
import { rescan } from './rescan.ts';

export default definePlugin({
  name: '${name}',
  version: pkg.version,
  sdk: pkg.transcoda.sdk,
  integration,
  nodes: [rescan],
});
`,
    'src/rescan.test.ts': `import { fakeHookContext, fakePluginContext, runFinishRun } from '${SDK}/testing';
import { describe, expect, it } from 'vitest';
import { folderOf, rescan } from './rescan.ts';

describe('rescan', () => {
  it('asks for the folder as the server sees it, through the path mappings', async () => {
    const plugin = fakePluginContext({
      settings: { url: 'http://media-server:8096', apiKey: 'k3y-for-tests' },
      mappings: [{ local: '/data/shows', remote: '/shows' }],
      responses: [{ match: { url: 'http://media-server:8096/library/refresh' }, status: 204 }],
    });
    const result = await runFinishRun(
      rescan,
      {
        ...fakeHookContext({ plugin }),
        originalPath: '/data/shows/Example Show/S01E01.mkv',
        newPath: '/data/shows/Example Show/S01E01.mkv',
        replacedTo: 'recycle',
        beforeBytes: 2000,
        afterBytes: 1000,
        outcome: 'replaced',
        containerChanged: false,
        problemsSoFar: [],
        jobUrl: null,
        workflowName: 'Shrink',
      },
      {},
    );
    expect(result).toEqual({ ok: true, message: 'rescanning /shows/Example Show' });
  });

  it('folderOf keeps the root', () => {
    expect(folderOf('/a.mkv')).toBe('/');
  });
});
`,
  };
}

function conditionSource(name: string): Record<string, string> {
  return {
    'src/larger-than.ts': `import { defineNode } from '${SDK}';
import { z } from 'zod';

const MB = 1_000_000;

export const largerThan = defineNode({
  type: '${name}:larger-than',
  version: 1,
  kind: 'condition',
  title: 'Larger than?',
  description: 'Branches on the size of the file.',
  icon: 'scale',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [
    { id: 'pass', label: 'Yes', type: 'file' },
    { id: 'else', label: 'No', type: 'file' },
  ],
  settings: z.object({
    megabytes: z.number().int().min(0).default(1000).describe('Size in MB'),
  }),
  async decide(ctx, settings) {
    const mb = Math.round(ctx.file.sizeBytes / MB);
    return ctx.file.sizeBytes > settings.megabytes * MB
      ? { port: 'pass', reason: \`\${mb} MB is more than \${settings.megabytes} MB\` }
      : { port: 'else', reason: \`\${mb} MB is not more than \${settings.megabytes} MB\` };
  },
});
`,
    'src/index.ts': `import { definePlugin } from '${SDK}';
import pkg from '../package.json' with { type: 'json' };
import { largerThan } from './larger-than.ts';

export default definePlugin({
  name: '${name}',
  version: pkg.version,
  sdk: pkg.transcoda.sdk,
  nodes: [largerThan],
});
`,
    'src/larger-than.test.ts': `import { fakeHookContext, runDecide } from '${SDK}/testing';
import { describe, expect, it } from 'vitest';
import { largerThan } from './larger-than.ts';

const withSize = (sizeBytes: number) => {
  const ctx = fakeHookContext();
  return { ...ctx, file: { ...ctx.file, sizeBytes } };
};

describe('larger than', () => {
  it('takes Yes above the size and No at or below it', async () => {
    expect(await runDecide(largerThan, withSize(3_000_000_000), { megabytes: 1000 })).toMatchObject({
      port: 'pass',
    });
    expect(await runDecide(largerThan, withSize(1_000_000_000), { megabytes: 1000 })).toMatchObject({
      port: 'else',
    });
  });
});
`,
  };
}

/** Every file of a new plugin project, by path relative to its folder. */
export function starterFiles(
  name: string,
  template: Template,
  sdkVersion: string,
): Record<string, string> {
  const source =
    template === 'notify'
      ? notifySource(name)
      : template === 'media-server'
        ? mediaServerSource(name)
        : conditionSource(name);
  return {
    'package.json': packageJson(name, template, sdkVersion),
    'tsconfig.json': TSCONFIG,
    'tsdown.config.ts': TSDOWN_CONFIG.replace("'NAME'", `'${name}'`),
    '.gitignore': GITIGNORE,
    'README.md': readme(name, template),
    'AGENTS.md': agents(name),
    '.github/workflows/release.yml': RELEASE_WORKFLOW,
    ...source,
  };
}
