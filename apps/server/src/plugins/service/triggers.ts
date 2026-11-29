// A plugin trigger, as core calls it when its webhook arrives (docs/dev/plugins-host.md,
// "Triggers"). The plugin's answer is untrusted: it is checked here before core acts on it.
import { createHash } from 'node:crypto';
import type { JsonValue } from '@transcoda/shared';
import { z } from 'zod';
import type { TriggerMetadata } from '../../db/repos/plugins.ts';
import { PluginCallError } from '../runtime/process.ts';
import type { PluginSupervisor } from '../runtime/supervisor.ts';
import type { Installed } from './types.ts';

/** The most files one trigger call may name; a larger answer is refused as invalid. */
export const TRIGGER_MAX_FILES = 100;
const MAX_TEXT = 2000;
const MAX_PATH = 4096;

/** How a trigger's caller presents its token: Basic auth (the password) or a named header. */
export type TriggerAuth = { basic: true } | { header: string };

export const TriggerAuthSchema = z.union([
  z.object({ basic: z.literal(true) }),
  z.object({ header: z.string().min(1).max(200) }),
]);

const TriggerResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('files'),
    files: z
      .array(
        z.object({
          path: z.string().min(1).max(MAX_PATH),
          note: z.string().max(MAX_TEXT),
          dedupKey: z.string().max(MAX_TEXT).optional(),
        }),
      )
      .max(TRIGGER_MAX_FILES),
  }),
  z.object({ kind: z.literal('ignore'), reason: z.string().max(MAX_TEXT) }),
  z.object({ kind: z.literal('test'), message: z.string().max(MAX_TEXT) }),
]);
type ParsedAnswer = z.infer<typeof TriggerResultSchema>;
type ParsedFile = Extract<ParsedAnswer, { kind: 'files' }>['files'][number];

/**
 * A checked answer. `duplicate`: the file's `dedupKey` was already delivered by this trigger less
 * than `TRIGGER_DEDUP_WINDOW_MS` ago, so core does not queue it again.
 */
export type TriggerAnswer =
  | Exclude<ParsedAnswer, { kind: 'files' }>
  | { kind: 'files'; files: Array<ParsedFile & { duplicate: boolean }> };

/** How long a `dedupKey` suppresses a repeat, counted from its first delivery. */
export const TRIGGER_DEDUP_WINDOW_MS = 5 * 60_000;
/** The most keys remembered at once; past it the oldest is forgotten first. */
export const TRIGGER_DEDUP_MAX_KEYS = 10_000;

/**
 * The `dedupKey`s triggers delivered in the last `TRIGGER_DEDUP_WINDOW_MS`, per plugin and trigger.
 * Held in memory only, so a restart forgets them (a repeat after one is queued by the usual rules,
 * which do not queue a file twice anyway). Keys are stored hashed, so an entry's size is fixed.
 */
export class TriggerDedup {
  /** Hashed key → when it was first delivered; insertion order is delivery order. */
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly maxKeys = TRIGGER_DEDUP_MAX_KEYS,
  ) {}

  /** True when `key` was delivered by this trigger within the window; otherwise remembers it. */
  repeat(plugin: string, trigger: string, key: string): boolean {
    const at = this.now();
    this.forgetExpired(at);
    const id = createHash('sha256')
      .update(JSON.stringify([plugin, trigger, key]))
      .digest('hex');
    if (this.seen.has(id)) return true;
    while (this.seen.size >= this.maxKeys) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
    this.seen.set(id, at);
    return false;
  }

  /** Keys remembered right now (for tests). */
  get size(): number {
    return this.seen.size;
  }

  private forgetExpired(at: number): void {
    for (const [id, first] of this.seen) {
      if (at - first < TRIGGER_DEDUP_WINDOW_MS) return;
      this.seen.delete(id);
    }
  }
}

/** The request a trigger's `handle` gets (credentials already removed by the caller). */
export interface TriggerRequest {
  method: string;
  headers: Record<string, string>;
  body: JsonValue;
}

export type TriggerCall =
  | { ok: true; answer: TriggerAnswer }
  /** `unavailable`: the plugin is not running. `failed`: it threw, timed out or answered nonsense. */
  | { ok: false; kind: 'unavailable' | 'failed'; message: string };

export interface PluginTrigger {
  auth: TriggerAuth;
  call(request: TriggerRequest): Promise<TriggerCall>;
}

/** The webhook path core serves trigger `id` of plugin `name` at (`TRIGGER_PATH` in http/trigger.ts). */
export function triggerPath(name: string, id: string): string {
  return `/api/triggers/${encodeURIComponent(name)}/${encodeURIComponent(id)}`;
}

/**
 * Trigger `id` of the installed plugin `rec`, or null when it has none by that id. `dedup` is shared
 * by every call of every trigger (one per `PluginService`), so a repeat is seen across requests.
 */
export function pluginTrigger(
  supervisor: Pick<PluginSupervisor, 'call' | 'status'>,
  rec: Installed | null,
  id: string,
  dedup: TriggerDedup,
): PluginTrigger | null {
  const meta: TriggerMetadata | undefined = rec?.triggers.find((t) => t.id === id);
  if (!rec || !meta) return null;
  const auth = TriggerAuthSchema.safeParse(meta.auth);
  // A trigger that announced an auth core does not know is never callable.
  if (!auth.success) return null;
  return {
    auth: auth.data,
    async call(request) {
      const state = supervisor.status(rec.name)?.state ?? 'not installed';
      if (state !== 'running') {
        return { ok: false, kind: 'unavailable', message: `plugin ${rec.name} is ${state}` };
      }
      try {
        // Triggers have no stored settings, by decision (#320): the ones so far need none, their
        // path mappings come from the integration settings. The plugin gets its schema's defaults.
        const r = await supervisor.call(rec.name, {
          type: 'trigger',
          triggerId: id,
          request: { ...request, settings: {} } as unknown as JsonValue,
        });
        if (!r.ok) return { ok: false, kind: 'failed', message: r.error.message };
        const answer = TriggerResultSchema.safeParse(r.result);
        if (!answer.success) {
          return {
            ok: false,
            kind: 'failed',
            message: 'the plugin answered with an invalid result',
          };
        }
        const checked = answer.data;
        if (checked.kind !== 'files') return { ok: true, answer: checked };
        const files = checked.files.map((f) => ({
          ...f,
          duplicate: f.dedupKey !== undefined && dedup.repeat(rec.name, id, f.dedupKey),
        }));
        return { ok: true, answer: { kind: 'files', files } };
      } catch (err) {
        if (err instanceof PluginCallError) {
          // Retryable: it stopped or restarted meanwhile; anything else (a timeout) is its fault.
          return {
            ok: false,
            kind: err.retryable ? 'unavailable' : 'failed',
            message: err.message,
          };
        }
        throw err;
      }
    },
  };
}
