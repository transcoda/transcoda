// Plugin developer mode's side of the service: the switch, and probing, loading, unloading and
// staging the bundles `DevFolder` finds. Rules: docs/dev/plugins-host.md ("Plugin developer mode").
import type { NodeMetadata } from '@transcoda/sdk';
import type { SupervisorLimits } from '@transcoda/shared';
import { z } from 'zod';
import { getSetting, SETTING_KEYS } from '../../db/repos/settings.ts';
import type { Installer } from '../installer.ts';
import { devPluginRuntimes } from '../runtime/dev.ts';
import type { PluginRuntime, PluginSupervisor } from '../runtime/supervisor.ts';
import { type PluginSettings, policyOf } from '../settings.ts';
import { type DevBundle, DevFolder } from './dev-folder.ts';
import { messageOf } from './helpers.ts';
import type { Installed, PluginServiceDeps } from './types.ts';

/** What developer mode uses of the service. */
export interface DevOps {
  deps: PluginServiceDeps;
  installer: Installer;
  supervisor: PluginSupervisor;
  settings: PluginSettings;
  sdkVersion: string;
  /** Every dev plugin by name (TRANSCODA_DEV_PLUGINS and the folder): the service's own map. */
  dev: Map<string, Installed>;
  /** Every plugin name the service knows (installed and dev). */
  names(): string[];
  serial<T>(fn: () => Promise<T>): Promise<T>;
  registerNodes(name: string, version: string, nodes: NodeMetadata[]): void;
  unstage(name: string, version: string): Promise<void>;
}

export class DevMode {
  /** The development folder while the mode is in force. */
  private folder: DevFolder | null = null;
  /** The folder's plugins: the bytes each was loaded from, staged at every start. */
  private readonly bytes = new Map<string, Buffer>();
  /** Folder plugins a person disabled: a reload keeps them disabled. */
  private readonly disabled = new Set<string>();

  constructor(private readonly ops: DevOps) {}

  /** TRANSCODA_DEV_PLUGINS, at start: each bundle runs as the server's user (runtime/dev.ts). */
  async startListed(installed: string[], limits: SupervisorLimits): Promise<void> {
    const { config, log } = this.ops.deps;
    if (config.devPlugins.length === 0) return;
    const { runtimes, refused } = await devPluginRuntimes(
      config.devPlugins,
      config.pluginHostPath,
      {
        installed,
        limits,
        sdkVersion: this.ops.sdkVersion,
      },
    );
    for (const r of refused) {
      log.error({ msg: 'dev plugin not loaded', path: r.path, reason: r.reason });
    }
    const ts = this.ops.deps.now().toISOString();
    await Promise.all(
      runtimes.map(async (rt) => {
        const record: Installed = {
          name: rt.name,
          version: rt.version,
          enabled: true,
          catalogUrl: null,
          sha256: rt.sha256,
          manifest: rt.manifest,
          nodes: [],
          integration: null,
          triggers: [],
          signedBy: null,
          installedAt: ts,
          updatedAt: ts,
          dev: true,
        };
        this.ops.dev.set(rt.name, record);
        log.warn({ msg: 'dev plugin', plugin: rt.name, version: rt.version, path: rt.bundlePath });
        const ready = await this.ops.supervisor.add(rt);
        if (ready === null || 'error' in ready) return;
        record.nodes = ready.nodes as unknown as NodeMetadata[];
        record.integration = ready.integration;
        record.triggers = ready.triggers;
        try {
          this.ops.registerNodes(rt.name, rt.version, record.nodes);
        } catch (err) {
          log.error({ msg: 'dev plugin nodes refused', plugin: rt.name, error: messageOf(err) });
        }
      }),
    );
  }

  /** The Settings switch is on and TRANSCODA_PLUGIN_DEV_DIR is set. */
  wanted(): boolean {
    if (this.ops.deps.config.pluginDevDir === null) return false;
    try {
      return getSetting(this.ops.deps.db, SETTING_KEYS.pluginDevMode, z.boolean()) === true;
    } catch {
      return false; // a row that is not valid reads as the default, off
    }
  }

  /** The switch changed: load or unload the folder (in the background). */
  apply(on: boolean): void {
    const want = on && this.ops.deps.config.pluginDevDir !== null;
    if (want && this.folder === null) void this.start();
    if (!want && this.folder !== null) void this.stop();
  }

  /** Whether the mode is in force, and the folder's bundles that are not loaded. */
  status(): { on: boolean; refused: Array<{ file: string; reason: string }> } {
    return { on: this.folder !== null, refused: this.folder?.refused() ?? [] };
  }

  /** `name` is a plugin of the development folder (not TRANSCODA_DEV_PLUGINS). */
  isFolderPlugin(name: string): boolean {
    return this.bytes.has(name);
  }

  /** A person enabled `name`: a later reload starts it enabled. */
  enabled(name: string): void {
    this.disabled.delete(name);
  }

  async start(): Promise<void> {
    const { deps } = this.ops;
    const dir = deps.config.pluginDevDir;
    if (dir === null || this.folder !== null) return;
    const folder = new DevFolder({
      dir,
      sdkVersion: this.ops.sdkVersion,
      log: deps.log,
      taken: () => {
        const own = new Set(folder.names());
        return new Set(this.ops.names().filter((n) => !own.has(n)));
      },
      probe: (b) => this.probe(b),
      load: (b) => this.load(b),
      unload: (name) => this.unload(name),
      serial: (fn) => this.ops.serial(fn),
      changed: () => this.publish(),
      pollMs: deps.devPollMs,
    });
    this.folder = folder;
    deps.log.warn({ msg: 'plugin developer mode is on', dir });
    this.publish();
    await folder.start();
  }

  async stop(): Promise<void> {
    const folder = this.folder;
    if (folder === null) return;
    this.folder = null;
    await folder.stop();
    this.ops.deps.log.info({ msg: 'plugin developer mode is off' });
    this.publish();
  }

  /** The mode or a folder refusal changed: clients refetch the list (no plugin of its own). */
  private publish(): void {
    this.ops.deps.events.publish({
      type: 'plugins.changed',
      name: '',
      state: 'disabled',
      stateReason: 'development folder',
    });
  }

  /**
   * A development bundle's manifest, from one start in a throw-away host: as a plugin user over a
   * staged copy of the bytes just read when isolation is on (like every host), never the server's.
   */
  private async probe(b: Omit<DevBundle, 'manifest'>): ReturnType<PluginSupervisor['probe']> {
    const { installer, supervisor, deps } = this.ops;
    const iso = deps.config.pluginIsolation;
    if (iso === null) return supervisor.probe(b.path);
    const id = { name: 'development-bundle', version: `0.0.0-${b.sha256.slice(0, 16)}` };
    let staged: string;
    try {
      staged = await installer.stage(id.name, id.version, b.bytes, iso.runDir);
    } catch (err) {
      return { ok: false, reason: `cannot stage bundle: ${messageOf(err)}` };
    }
    try {
      return await supervisor.probe(staged);
    } finally {
      await installer.unstage(id.name, id.version, iso.runDir);
    }
  }

  /** Runs a probed bundle as its plugin, with the settings kept for its name. */
  private async load(b: DevBundle): Promise<void> {
    const { supervisor, deps } = this.ops;
    const m = b.manifest;
    const ts = deps.now().toISOString();
    const record: Installed = {
      name: m.name,
      version: m.version,
      enabled: !this.disabled.has(m.name),
      catalogUrl: null,
      sha256: b.sha256,
      manifest: m,
      nodes: [],
      integration: null,
      triggers: [],
      signedBy: null,
      installedAt: ts,
      updatedAt: ts,
      dev: true,
    };
    this.ops.dev.set(m.name, record);
    this.bytes.set(m.name, b.bytes);
    // Settings a person saved for this name earlier in this process (kept in memory).
    const { settings } = this.ops.settings.open(m.name);
    const ready = await supervisor.add({
      name: m.name,
      version: m.version,
      bundlePath: b.path,
      sha256: b.sha256,
      manifest: m,
      settings,
      policy: { allowedOrigins: [], allowInsecureTls: false },
      enabled: record.enabled,
    });
    if (ready === null || 'error' in ready) return;
    record.nodes = ready.nodes as unknown as NodeMetadata[];
    record.integration = ready.integration;
    record.triggers = ready.triggers;
    supervisor.setPolicy(m.name, policyOf(record, settings));
    try {
      this.ops.registerNodes(m.name, m.version, record.nodes);
    } catch (err) {
      const reason = `its nodes cannot be registered: ${messageOf(err)}`;
      deps.log.error({ msg: 'development plugin stopped', plugin: m.name, reason });
      await supervisor.markStopped(m.name, reason);
    }
  }

  /** Stops and forgets a folder plugin, remembering whether it was disabled. */
  private async unload(name: string): Promise<void> {
    const { supervisor, deps } = this.ops;
    const rec = this.ops.dev.get(name);
    if (rec === undefined) return;
    if (supervisor.status(name)?.state === 'disabled') this.disabled.add(name);
    else this.disabled.delete(name);
    await supervisor.remove(name);
    deps.registry.removeBySource(name);
    this.ops.dev.delete(name);
    this.bytes.delete(name);
    await this.ops.unstage(name, rec.version);
    // As `remove` words it: clients refetch the list, and the plugin is gone from it.
    deps.events.publish({
      type: 'plugins.changed',
      name,
      state: 'disabled',
      stateReason: 'removed',
    });
  }

  /**
   * Before every start of a dev plugin: TRANSCODA_DEV_PLUGINS runs from its own path as the
   * server's user; a folder plugin runs, like any plugin, from a staged copy of its loaded bytes.
   */
  async bundle(
    rt: PluginRuntime,
  ): Promise<{ ok: true; bundlePath: string } | { ok: false; reason: string }> {
    const bytes = this.bytes.get(rt.name);
    const iso = this.ops.deps.config.pluginIsolation;
    if (bytes === undefined || iso === null || rt.isolated === false) {
      return { ok: true, bundlePath: rt.bundlePath };
    }
    try {
      const staged = await this.ops.installer.stage(rt.name, rt.version, bytes, iso.runDir);
      return { ok: true, bundlePath: staged };
    } catch (err) {
      return { ok: false, reason: `cannot stage bundle: ${messageOf(err)}` };
    }
  }
}
