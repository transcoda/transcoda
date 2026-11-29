import type { HostResult } from '@transcoda/shared';
import { describe, expect, it, vi } from 'vitest';
import { PluginCallError } from '../runtime/process.ts';
import {
  pluginTrigger,
  TRIGGER_DEDUP_WINDOW_MS,
  TRIGGER_MAX_FILES,
  TriggerDedup,
} from './triggers.ts';
import type { Installed } from './types.ts';

const rec = (auth: unknown): Installed =>
  ({
    name: 'arr',
    triggers: [{ id: 'import', title: 'I', description: 'd', icon: 'i', settingsSchema: {}, auth }],
  }) as unknown as Installed;

function supervisor(answer: () => Promise<HostResult>, state = 'running') {
  return {
    call: vi.fn(answer),
    status: vi.fn(() => ({ state }) as never),
  };
}
const ok = (result: unknown) => async () => ({ id: '1', ok: true, result }) as HostResult;
const request = { method: 'POST', headers: {}, body: { eventType: 'Download' } };

describe('pluginTrigger', () => {
  it('is null for an unknown plugin, trigger id or auth', () => {
    const sup = supervisor(ok(null));
    expect(pluginTrigger(sup, null, 'import', new TriggerDedup())).toBeNull();
    expect(pluginTrigger(sup, rec({ basic: true }), 'other', new TriggerDedup())).toBeNull();
    expect(pluginTrigger(sup, rec({ query: 'key' }), 'import', new TriggerDedup())).toBeNull();
    expect(pluginTrigger(sup, rec({ header: '' }), 'import', new TriggerDedup())).toBeNull();
  });

  it('calls the plugin with the request and empty settings, and returns a checked answer', async () => {
    const files = [{ path: '/tv/a.mkv', note: 'imported' }];
    const sup = supervisor(ok({ kind: 'files', files }));
    const trigger = pluginTrigger(sup, rec({ basic: true }), 'import', new TriggerDedup());
    expect(trigger?.auth).toEqual({ basic: true });
    expect(await trigger?.call(request)).toEqual({
      ok: true,
      answer: { kind: 'files', files: [{ ...files[0], duplicate: false }] },
    });
    expect(sup.call).toHaveBeenCalledWith('arr', {
      type: 'trigger',
      triggerId: 'import',
      request: { ...request, settings: {} },
    });
  });

  it('an answer that breaks the shape or names too many files fails', async () => {
    const many = Array.from({ length: TRIGGER_MAX_FILES + 1 }, () => ({ path: '/a', note: '' }));
    for (const bad of [
      null,
      { kind: 'files' },
      { kind: 'files', files: [{ path: '', note: '' }] },
      { kind: 'files', files: many },
      { kind: 'queue-everything' },
      { kind: 'test', message: 'x'.repeat(2001) },
    ]) {
      const trigger = pluginTrigger(
        supervisor(ok(bad)),
        rec({ basic: true }),
        'import',
        new TriggerDedup(),
      );
      expect(await trigger?.call(request)).toMatchObject({ ok: false, kind: 'failed' });
    }
  });

  it('a plugin that is not running is unavailable, without a call', async () => {
    const sup = supervisor(ok(null), 'stopped');
    const trigger = pluginTrigger(sup, rec({ basic: true }), 'import', new TriggerDedup());
    expect(await trigger?.call(request)).toEqual({
      ok: false,
      kind: 'unavailable',
      message: 'plugin arr is stopped',
    });
    expect(sup.call).not.toHaveBeenCalled();
  });

  it('a timeout fails; a restart under way is unavailable; an error answer fails with its text', async () => {
    const timeout = supervisor(async () => {
      throw new PluginCallError('plugin arr timed out after 5 s', false);
    });
    const restart = supervisor(async () => {
      throw new PluginCallError('plugin arr restarted', true);
    });
    const thrown = supervisor(
      async () => ({ id: '1', ok: false, error: { message: 'boom' } }) as HostResult,
    );
    const call = (sup: ReturnType<typeof supervisor>) =>
      pluginTrigger(sup, rec({ basic: true }), 'import', new TriggerDedup())?.call(request);
    expect(await call(timeout)).toMatchObject({ ok: false, kind: 'failed' });
    expect(await call(restart)).toMatchObject({ ok: false, kind: 'unavailable' });
    expect(await call(thrown)).toEqual({ ok: false, kind: 'failed', message: 'boom' });
  });
});

/** A clock the test moves by hand. */
function fakeClock() {
  let ms = 1_000;
  return {
    now: () => ms,
    advance: (by: number) => {
      ms += by;
    },
  };
}

describe('TriggerDedup', () => {
  it('a key repeats within 5 minutes of its first delivery, then counts as new again', () => {
    const clock = fakeClock();
    const dedup = new TriggerDedup(clock.now);
    expect(dedup.repeat('arr', 'import', 'k')).toBe(false);
    clock.advance(TRIGGER_DEDUP_WINDOW_MS - 1);
    // A repeat does not extend the window: it still ends 5 minutes after the first delivery.
    expect(dedup.repeat('arr', 'import', 'k')).toBe(true);
    clock.advance(1);
    expect(dedup.repeat('arr', 'import', 'k')).toBe(false);
    expect(dedup.repeat('arr', 'import', 'k')).toBe(true);
  });

  it('keys are per plugin and trigger', () => {
    const dedup = new TriggerDedup(fakeClock().now);
    expect(dedup.repeat('arr', 'import', 'k')).toBe(false);
    expect(dedup.repeat('arr', 'upgrade', 'k')).toBe(false);
    expect(dedup.repeat('other', 'import', 'k')).toBe(false);
    // No mix-up from joining the parts.
    expect(dedup.repeat('ar', 'rimport', 'k')).toBe(false);
    expect(dedup.repeat('arr', 'import', 'k')).toBe(true);
  });

  it('holds at most its cap, forgetting the oldest key first, and drops expired keys', () => {
    const clock = fakeClock();
    const dedup = new TriggerDedup(clock.now, 3);
    for (const k of ['a', 'b', 'c', 'd']) dedup.repeat('arr', 'import', k);
    expect(dedup.size).toBe(3);
    expect(dedup.repeat('arr', 'import', 'b')).toBe(true);
    expect(dedup.repeat('arr', 'import', 'a')).toBe(false);
    clock.advance(TRIGGER_DEDUP_WINDOW_MS);
    dedup.repeat('arr', 'import', 'e');
    expect(dedup.size).toBe(1);
  });

  it('a trigger marks a file whose dedupKey it delivered lately as a duplicate', async () => {
    const clock = fakeClock();
    const dedup = new TriggerDedup(clock.now);
    const files = [
      { path: '/tv/a.mkv', note: 'imported', dedupKey: 'ep-1' },
      { path: '/tv/b.mkv', note: 'imported' },
    ];
    const sup = supervisor(ok({ kind: 'files', files }));
    const call = async () => {
      const r = await pluginTrigger(sup, rec({ basic: true }), 'import', dedup)?.call(request);
      if (!r?.ok || r.answer.kind !== 'files') throw new Error('expected files');
      return r.answer.files.map((f) => f.duplicate);
    };
    expect(await call()).toEqual([false, false]);
    // A file without a key is never a duplicate.
    expect(await call()).toEqual([true, false]);
    clock.advance(TRIGGER_DEDUP_WINDOW_MS);
    expect(await call()).toEqual([false, false]);
  });
});
