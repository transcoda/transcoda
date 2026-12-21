// Why an enum option is unavailable on this server (`x-transcoda-option-needs`), from
// `system.capabilities()`. Fetched once per page load and shared; a failed fetch counts every need
// as met (the server's validation still refuses what cannot run) and is retried by the next field
// that mounts.
import type { CapabilitiesOutput } from '@transcoda/contract';
import { useEffect, useState } from 'react';
import { api } from '../../../api/client.ts';

/** Each need that is missing here → why. A need not in the map is met (or unknown). */
export type MissingNeeds = ReadonlyMap<string, string>;

/** How the note under the control names each need. */
const NEED_TEXT: Readonly<Record<string, string>> = { vulkan: 'a Vulkan GPU' };

export const needText = (need: string): string => NEED_TEXT[need] ?? need;

/**
 * The needs this server lacks. `vulkan`: no GPU where libplacebo runs (the startup probe's
 * `vulkan` entries), with the first entry's reason.
 */
export function missingNeeds(caps: CapabilitiesOutput): MissingNeeds {
  const missing = new Map<string, string>();
  if (!caps.available) {
    missing.set('vulkan', 'ffmpeg is not available');
    return missing;
  }
  const vulkan = caps.vulkan ?? [];
  if (!vulkan.some((v) => v.available)) {
    const why = vulkan.find((v) => !v.available);
    missing.set('vulkan', why && !why.available ? why.error : 'no Vulkan GPU was found');
  }
  return missing;
}

let cached: Promise<MissingNeeds> | null = null;

/** Every mounted field's setter: a retry that succeeds reaches the fields an earlier one failed. */
const listeners = new Set<(m: MissingNeeds) => void>();

function load(): Promise<MissingNeeds> {
  if (!cached) {
    cached = api.system
      .capabilities()
      .then((caps) => {
        const m = missingNeeds(caps);
        for (const set of listeners) set(m);
        return m;
      })
      .catch(() => {
        cached = null;
        return new Map();
      });
  }
  return cached;
}

/** The missing needs once loaded (none until then, or when `enabled` is false). */
export function useMissingNeeds(enabled: boolean): MissingNeeds {
  const [missing, setMissing] = useState<MissingNeeds>(() => new Map());
  useEffect(() => {
    if (!enabled) return;
    listeners.add(setMissing);
    let live = true;
    void load().then((m) => {
      if (live) setMissing(m);
    });
    return () => {
      live = false;
      listeners.delete(setMissing);
    };
  }, [enabled]);
  return missing;
}
