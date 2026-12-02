// Plugin developer mode: the bundles in TRANSCODA_PLUGIN_DEV_DIR, loaded unsigned while the
// Settings switch is on, and reloaded when one changes. They run like any plugin (own process, own
// plugin user, a staged copy, the controlled HTTP client); only the catalog, checksum and signature
// are skipped. A bundle with the name of an installed plugin is refused, never loaded in its place.
// The rules: docs/dev/plugins-host.md ("Plugin developer mode").
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginManifest } from '@transcoda/shared';
import semver from 'semver';
import type { Logger } from '../../platform/logger.ts';
import { declarativeClaimProblem } from '../trust/declarative.ts';
import { messageOf } from './helpers.ts';

/** How often the folder is looked at; a change is acted on once it has held for one look. */
export const DEV_POLL_MS = 1000;

/** One bundle of the folder, read and probed, ready to run. */
export interface DevBundle {
  /** Relative to the folder, as the Plugins page shows it. */
  file: string;
  /** The real path (the sandbox's read grant is for the file, not a link to it). */
  path: string;
  bytes: Buffer;
  sha256: string;
  manifest: PluginManifest;
}

export interface DevFolderDeps {
  dir: string;
  sdkVersion: string;
  log: Logger;
  /** Names of plugins that are not this folder's (installed ones, TRANSCODA_DEV_PLUGINS). */
  taken(): ReadonlySet<string>;
  /** Starts the bundle once in a throw-away sandboxed host and returns its manifest. */
  probe(
    bundle: Omit<DevBundle, 'manifest'>,
  ): Promise<{ ok: true; manifest: PluginManifest } | { ok: false; reason: string }>;
  /** Runs it as plugin `manifest.name` (enabled unless the person had disabled that name). */
  load(bundle: DevBundle): Promise<void>;
  /** Stops and forgets plugin `name`. */
  unload(name: string): Promise<void>;
  /** One lifecycle change at a time, with install, update and the rest. */
  serial<T>(fn: () => Promise<T>): Promise<T>;
  /** Something about the folder changed that the plugin list shows (a refusal came or went). */
  changed(): void;
  pollMs?: number | undefined;
}

interface Seen {
  stamp: string;
  sha256: string | null;
  /** The plugin this file runs as, or null when it is refused. */
  name: string | null;
  reason: string | null;
  /** Refused because another plugin has this name: tried again once it is free. */
  conflict: string | null;
}

/** A declarative plugin's document (plugin-sdk.md, "Declarative plugins"). */
const DECLARATIVE_SUFFIX = '.plugin.json';

function isBundle(name: string, js: boolean): boolean {
  if (name.startsWith('.')) return false;
  return (js && name.endsWith('.js')) || name.endsWith(DECLARATIVE_SUFFIX);
}

/**
 * The bundles of the folder, sorted: `*.js` and `*.plugin.json` in it, and one folder down
 * `*\/dist/*.js` and `*\/*.plugin.json`.
 */
async function bundleFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isFile() && isBundle(e.name, true)) out.push(e.name);
    if (!e.isDirectory() || e.name === 'node_modules') continue;
    const own = await readdir(join(dir, e.name), { withFileTypes: true }).catch(() => []);
    for (const f of own) {
      if (f.isFile() && isBundle(f.name, false)) out.push(join(e.name, f.name));
    }
    const dist = join(dir, e.name, 'dist');
    const inner = await readdir(dist, { withFileTypes: true }).catch(() => []);
    for (const f of inner) {
      if (f.isFile() && isBundle(f.name, true)) out.push(join(e.name, 'dist', f.name));
    }
  }
  return out.sort();
}

export class DevFolder {
  private readonly seen = new Map<string, Seen>();
  /** Stamps from the last look, for files not yet acted on (a build still writing). */
  private readonly pending = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private folderError: string | null = null;

  constructor(private readonly deps: DevFolderDeps) {}

  /** Loads what the folder holds now, then keeps looking. */
  async start(): Promise<void> {
    this.stopped = false;
    await this.look(true);
    this.timer = setInterval(() => void this.look(false), this.deps.pollMs ?? DEV_POLL_MS);
    this.timer.unref();
  }

  /** Stops looking and unloads every bundle of the folder. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.running;
    const names = this.names();
    this.seen.clear();
    this.pending.clear();
    this.folderError = null;
    for (const name of names) await this.deps.unload(name);
  }

  /** The plugins this folder runs. */
  names(): string[] {
    return [...this.seen.values()].flatMap((s) => (s.name === null ? [] : [s.name]));
  }

  /** Bundles that are not loaded, each with the reason (and the folder itself when unreadable). */
  refused(): Array<{ file: string; reason: string }> {
    const out = [...this.seen.entries()].flatMap(([file, s]) =>
      s.reason === null ? [] : [{ file, reason: s.reason }],
    );
    return this.folderError === null ? out : [{ file: '.', reason: this.folderError }, ...out];
  }

  /** One look at the folder; never two at once, never throws. */
  look(initial: boolean): Promise<void> {
    if (this.running !== null) return this.running;
    this.running = this.deps
      .serial(() => this.scan(initial))
      .catch((err) => {
        // A look that queued behind the server's shutdown has nothing to report.
        if (this.stopped || messageOf(err) === 'the server is shutting down') return;
        this.deps.log.warn({ msg: 'plugin development folder', error: messageOf(err) });
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async scan(initial: boolean): Promise<void> {
    if (this.stopped) return;
    let files: string[];
    try {
      files = await bundleFiles(this.deps.dir);
      this.setFolderError(null);
    } catch (err) {
      this.setFolderError(`cannot read the development folder: ${messageOf(err)}`);
      files = [];
    }
    let changed = false;
    for (const file of [...this.seen.keys()]) {
      if (files.includes(file)) continue;
      await this.drop(file);
      changed = true;
    }
    for (const file of files) {
      const stamp = await this.stampOf(file);
      if (stamp === null) continue;
      const known = this.seen.get(file);
      const freed =
        known !== undefined &&
        known.conflict !== null &&
        this.holder(known.conflict, file) === null;
      if (known?.stamp === stamp && !freed) continue;
      // Acted on once the file has looked the same twice, so a bundle still being written waits.
      if (!initial && !freed && this.pending.get(file) !== stamp) {
        this.pending.set(file, stamp);
        continue;
      }
      this.pending.delete(file);
      changed = (await this.take(file, stamp, freed)) || changed;
    }
    if (changed) this.deps.changed();
  }

  private setFolderError(reason: string | null): void {
    if (reason === this.folderError) return;
    this.folderError = reason;
    if (reason !== null) this.deps.log.error({ msg: 'plugin development folder', reason });
    this.deps.changed();
  }

  private async stampOf(file: string): Promise<string | null> {
    try {
      const s = await stat(join(this.deps.dir, file));
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return null;
    }
  }

  private async drop(file: string): Promise<void> {
    const was = this.seen.get(file);
    this.seen.delete(file);
    this.pending.delete(file);
    if (was?.name) {
      await this.deps.unload(was.name);
      this.deps.log.info({ msg: 'development plugin unloaded', plugin: was.name, file });
    }
  }

  /** Who has plugin name `name` besides `file`: another plugin, another bundle here, or nobody. */
  private holder(name: string, file: string): string | null {
    if (this.deps.taken().has(name)) {
      return `a plugin named ${name} is already installed; a development plugin never replaces it. Remove the installed one, or give the development plugin another name`;
    }
    for (const [other, s] of this.seen) {
      if (other !== file && s.name === name) return `${other} already loads a plugin named ${name}`;
    }
    return null;
  }

  /** Reads, probes and (re)loads one file; whether anything the list shows changed. */
  private async take(file: string, stamp: string, retry = false): Promise<boolean> {
    const { log } = this.deps;
    const before = this.seen.get(file);
    let path: string;
    let bytes: Buffer;
    try {
      path = await realpath(join(this.deps.dir, file));
      bytes = await readFile(path);
    } catch {
      return false; // gone between the listing and the read: the next look drops it
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (before !== undefined && before.sha256 === sha256 && !retry) {
      before.stamp = stamp;
      return false;
    }
    if (before?.name) await this.deps.unload(before.name);
    const refuse = (reason: string, conflict: string | null = null): true => {
      this.seen.set(file, { stamp, sha256, name: null, reason, conflict });
      log.error({ msg: 'development plugin not loaded', file, reason });
      return true;
    };
    const probed = await this.deps.probe({ file, path, bytes, sha256 });
    if (!probed.ok) return refuse(probed.reason);
    const m = probed.manifest;
    // The host claims "declarative" only for a document it read as data; a development bundle is
    // still held to its own bytes, as an installed one is (trust/declarative.ts).
    const claim = declarativeClaimProblem(m, bytes);
    if (claim !== null) return refuse(claim);
    if (!semver.satisfies(this.deps.sdkVersion, m.sdk, { includePrerelease: true })) {
      return refuse(`sdk ${m.sdk} is not supported by this server (SDK ${this.deps.sdkVersion})`);
    }
    const held = this.holder(m.name, file);
    if (held !== null) return refuse(held, m.name);
    this.seen.set(file, { stamp, sha256, name: m.name, reason: null, conflict: null });
    await this.deps.load({ file, path, bytes, sha256, manifest: m });
    log.warn({
      msg: before?.name ? 'development plugin reloaded' : 'development plugin loaded',
      plugin: m.name,
      version: m.version,
      file,
    });
    return true;
  }
}
