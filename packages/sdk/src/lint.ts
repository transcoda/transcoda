// `lint`: checks a built plugin bundle the way Transcoda and the plugin review will, before a
// release. Static rules on the bundle's text (self-contained, no dynamic code, no way around the
// sandbox), then the bundle is loaded and its plugin checked as the plugin host reads it (manifest,
// SDK range, node types, settings schemas, migrations, network origins). The rules are the ones in
// docs/plugin-sdk.md; each problem is one line, so a release workflow can fail on them.
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PluginManifestSchema } from '@transcoda/shared';
import { integrationMetadata } from './integration.ts';
import { type AnyNodeDefinition, nodeMetadata } from './node.ts';
import { definePlugin, pluginManifest, SDK_VERSION, type TranscodaPlugin } from './plugin.ts';
import { satisfies, validRange, validVersion } from './semver-lite.ts';
import { triggerMetadata } from './trigger.ts';

/** The largest bundle Transcoda installs (`MAX_BUNDLE_BYTES` in the server's installer). */
export const MAX_BUNDLE_BYTES = 32 * 1024 * 1024;
const MAX_VERSION_LENGTH = 64;

// Built-in modules the sandbox refuses: files, processes, threads, code loading, sockets.
const REFUSED_MODULES =
  'fs|fs/promises|child_process|worker_threads|cluster|vm|inspector|module|net|tls|dgram|dns|dns/promises|http|https|http2';

/** Text rules: a pattern, and what it means. Each reports once per bundle. */
const TEXT_RULES: readonly [RegExp, (m: RegExpExecArray) => string][] = [
  [
    new RegExp(`\\bnode:(${REFUSED_MODULES})(?![\\w/])`),
    (m) => `uses node:${m[1]}, which the sandbox refuses`,
  ],
  [
    /^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])(?!node:)([^'"]+)\1/m,
    (m) => `imports "${m[2]}": a bundle must be self-contained (only node: built-ins stay outside)`,
  ],
  [
    /^\s*import\s*(['"])(?!node:)([^'"]+)\1/m,
    (m) => `imports "${m[2]}": a bundle must be self-contained (only node: built-ins stay outside)`,
  ],
  [/(?<![\w$.])require\s*\(/, () => 'calls require(): a bundle is an ES module and self-contained'],
  [/(?<![\w$.])import\s*\(/, () => 'uses a dynamic import(): no code may be loaded at run time'],
  [/\bprocess\.binding\b/, () => 'uses process.binding'],
  [/(?<![\w$.])eval\s*\(/, () => 'uses eval(): no dynamic code'],
  // zod probes whether code generation works with `new Function("")`; any other is dynamic code.
  [/\bnew\s+Function\b(?!\s*\(\s*(?:""|'')\s*\))/, () => 'uses new Function: no dynamic code'],
  [/(?<!\bnew\s+)(?<![\w$.])Function\s*\(/, () => 'calls Function(): no dynamic code'],
  [
    /\bglobalThis\.fetch\b|(?<![\w$.])fetch\s*\(/,
    () => 'uses the global fetch: the network is reachable only through ctx.plugin.fetch',
  ],
];

// The SDK's core-node context has a `fetch` method that only throws; it is not a call.
const SDK_FETCH_SHIM =
  /async fetch\(\)\s*\{\s*throw new FetchRefused\((["'])core nodes have no integration\1\);?\s*\}/g;

/** Problems in the bundle's text: one line each, without the file name. */
export function lintBundleText(text: string): string[] {
  const code = text.replace(SDK_FETCH_SHIM, '');
  const problems: string[] = [];
  for (const [pattern, say] of TEXT_RULES) {
    const m = pattern.exec(code);
    if (m) problems.push(say(m));
  }
  return problems;
}

function looksLikePlugin(d: unknown): d is TranscodaPlugin {
  if (d === null || typeof d !== 'object') return false;
  const p = d as Record<string, unknown>;
  return (
    typeof p.name === 'string' &&
    typeof p.version === 'string' &&
    typeof p.sdk === 'string' &&
    Array.isArray(p.nodes)
  );
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Migration problems of one node: every version a migration starts from must reach the current
 * one, one step at a time, without a gap, a fork or overshooting; a node past version 1 needs a
 * migration into its current version.
 */
export function migrationProblems(
  node: Pick<AnyNodeDefinition, 'type' | 'version' | 'migrations'>,
): string[] {
  const { type, version } = node;
  const steps = node.migrations ?? [];
  if (!Number.isInteger(version) || version < 1) {
    return [`${type}: version ${String(version)} is not a whole number from 1`];
  }
  const problems: string[] = [];
  for (const s of steps) {
    if (!Number.isInteger(s.from) || !Number.isInteger(s.to) || s.from < 1 || s.to <= s.from) {
      problems.push(`${type}: migration ${s.from} → ${s.to} must go from a version to a later one`);
    } else if (s.to > version) {
      problems.push(
        `${type}: migration ${s.from} → ${s.to} goes past the node's version ${version}`,
      );
    }
    if (typeof s.note !== 'string' || s.note.trim() === '') {
      problems.push(`${type}: migration ${s.from} → ${s.to} has no note`);
    }
  }
  if (problems.length > 0) return problems;
  if (version > 1 && !steps.some((s) => s.to === version)) {
    return [
      `${type}: version ${version} has no migration into it; add one from the version before, so saved workflows keep working`,
    ];
  }
  const starts = [...new Set(steps.map((s) => s.from))].sort((a, b) => a - b);
  for (const start of starts) {
    let at = start;
    while (at < version) {
      const next = steps.filter((s) => s.from === at);
      if (next.length !== 1) {
        problems.push(
          next.length === 0
            ? `${type}: no migration from version ${at} (on the way from ${start} to ${version})`
            : `${type}: ${next.length} migrations start at version ${at}; keep one`,
        );
        break;
      }
      at = (next[0] as { to: number }).to;
    }
  }
  return [...new Set(problems)];
}

/** Problems of a loaded plugin, as the plugin host and the installer would find them. */
export function lintPlugin(plugin: unknown, sdkVersion: string = SDK_VERSION): string[] {
  if (!looksLikePlugin(plugin)) {
    return ['the bundle has no plugin default export (export default definePlugin({ ... }))'];
  }
  const problems: string[] = [];
  const attempt = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      problems.push(messageOf(e));
    }
  };
  attempt(() => definePlugin(plugin));
  attempt(() => {
    const parsed = PluginManifestSchema.safeParse(pluginManifest(plugin));
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push(`manifest ${issue.path.join('.') || '(root)'}: ${issue.message}`);
      }
    }
  });
  if (plugin.version.length > MAX_VERSION_LENGTH || !validVersion(plugin.version)) {
    problems.push(`version "${plugin.version.slice(0, 60)}" is not a semver version (1.2.3)`);
  }
  if (!validRange(plugin.sdk)) {
    problems.push(`sdk "${plugin.sdk}" is not a semver range (for example '^1')`);
  } else if (!satisfies(sdkVersion, plugin.sdk)) {
    problems.push(
      `sdk "${plugin.sdk}" does not include SDK ${sdkVersion}, so Transcoda would not load it`,
    );
  }
  const seen = new Set<string>();
  for (const node of plugin.nodes) {
    if (seen.has(node.type)) problems.push(`node type ${node.type} is defined twice`);
    seen.add(node.type);
    attempt(() => nodeMetadata(node));
    problems.push(...migrationProblems(node));
  }
  if (plugin.integration) attempt(() => integrationMetadata(plugin.integration as never));
  const triggers = new Set<string>();
  for (const t of plugin.triggers ?? []) {
    if (triggers.has(t.id)) problems.push(`trigger ${t.id} is defined twice`);
    triggers.add(t.id);
    attempt(() => triggerMetadata(t));
  }
  return [...new Set(problems)];
}

export interface LintResult {
  file: string;
  /** One line each; empty when the bundle passes. */
  problems: string[];
  /** The loaded plugin's name and version, when it loaded. */
  plugin: { name: string; version: string; sdk: string; nodes: number } | null;
}

/**
 * Lints one built bundle: its size, its text, then the plugin it exports. Loading the bundle runs
 * its top-level code, so lint only your own bundles.
 */
export async function lintBundle(
  file: string,
  sdkVersion: string = SDK_VERSION,
): Promise<LintResult> {
  const bytes = await readFile(file);
  const problems: string[] = [];
  if (bytes.byteLength > MAX_BUNDLE_BYTES) {
    problems.push(
      `the bundle is ${bytes.byteLength} bytes; Transcoda takes at most ${MAX_BUNDLE_BYTES}`,
    );
  }
  const text = bytes.toString('utf8');
  problems.push(...lintBundleText(text));
  let plugin: unknown;
  try {
    // A fresh URL per content, so a rebuilt bundle is loaded again rather than taken from the cache.
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    plugin = ((await import(`${pathToFileURL(file).href}?v=${hash}`)) as { default?: unknown })
      .default;
  } catch (e) {
    problems.push(`the bundle does not load: ${messageOf(e)}`);
    return { file, problems, plugin: null };
  }
  problems.push(...lintPlugin(plugin, sdkVersion));
  if (!looksLikePlugin(plugin)) return { file, problems, plugin: null };
  if (
    /\.fetch\s*\(/.test(text.replace(SDK_FETCH_SHIM, '')) &&
    (plugin.integration?.allowedOrigins ?? []).length === 0
  ) {
    problems.push(
      'the plugin calls fetch but declares no allowedOrigins in its integration; every request would be refused',
    );
  }
  const expected = `${plugin.name}-${plugin.version}.js`;
  if (basename(file) !== expected) {
    problems.push(`the bundle is named ${basename(file)}; a release names it ${expected}`);
  }
  return {
    file,
    problems,
    plugin: {
      name: plugin.name,
      version: plugin.version,
      sdk: plugin.sdk,
      nodes: plugin.nodes.length,
    },
  };
}

/** Problems of a project's package.json against its built plugin. */
export function lintPackage(
  pkg: Record<string, unknown>,
  plugin: { version: string; sdk: string } | null,
): string[] {
  const problems: string[] = [];
  const deps = pkg.dependencies;
  if (deps !== null && typeof deps === 'object' && Object.keys(deps).length > 0) {
    problems.push(
      `package.json: "dependencies" must be empty (${Object.keys(deps).join(', ')}); a bundle inlines everything, so use devDependencies`,
    );
  }
  for (const script of ['preinstall', 'install', 'postinstall']) {
    const scripts = pkg.scripts as Record<string, unknown> | undefined;
    if (scripts?.[script] !== undefined) problems.push(`package.json: no "${script}" script`);
  }
  if (plugin !== null && pkg.version !== plugin.version) {
    problems.push(
      `package.json: version ${String(pkg.version)} differs from the bundle's ${plugin.version}; rebuild`,
    );
  }
  const declared = (pkg.transcoda as { sdk?: unknown } | undefined)?.sdk;
  if (plugin !== null && declared !== undefined && declared !== plugin.sdk) {
    problems.push(
      `package.json: transcoda.sdk "${String(declared)}" differs from the plugin's sdk "${plugin.sdk}"`,
    );
  }
  return problems;
}

/** The bundles `lint` checks for a path: the file itself, or a project's `dist/*.js`. */
export async function bundlesOf(
  path: string,
): Promise<{ files: string[]; project: string | null }> {
  const st = await stat(path);
  if (st.isFile()) return { files: [path], project: null };
  const dist = join(path, 'dist');
  const names = await readdir(dist).catch(() => [] as string[]);
  return {
    files: names
      .filter((n) => n.endsWith('.js'))
      .sort()
      .map((n) => join(dist, n)),
    project: path,
  };
}

/** `transcoda-plugin lint [path]`: the exit code; one line per problem on `err`. */
export async function runLint(
  path: string,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  let found: Awaited<ReturnType<typeof bundlesOf>>;
  try {
    found = await bundlesOf(path);
  } catch (e) {
    err(`${path}: ${messageOf(e)}`);
    return 1;
  }
  if (found.files.length === 0) {
    err(`${join(path, 'dist')}: no bundle; run npm run build first`);
    return 1;
  }
  let failed = false;
  for (const file of found.files) {
    const result = await lintBundle(file);
    if (found.project !== null) {
      const pkg = await readFile(join(found.project, 'package.json'), 'utf8')
        .then((t) => JSON.parse(t) as Record<string, unknown>)
        .catch(() => null);
      if (pkg !== null) result.problems.push(...lintPackage(pkg, result.plugin));
    }
    for (const p of result.problems) err(`${file}: ${p}`);
    if (result.problems.length > 0) failed = true;
    else if (result.plugin !== null) {
      const { name, version, nodes } = result.plugin;
      out(`${file}: ok (${name} ${version}, ${nodes} node${nodes === 1 ? '' : 's'})`);
    }
  }
  return failed ? 1 : 0;
}
