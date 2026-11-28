import type { WhatsNewOutput } from '@transcoda/contract';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.ts';

/** The last answer, shared by the top bar and About: navigation does not refetch. */
let known: WhatsNewOutput | null = null;
/** Every mounted consumer, so an answer (or a dismissal) reaches all of them. */
const listeners = new Set<(status: WhatsNewOutput) => void>();
let loading = false;

/** Test hook: forget the shared answer. */
export function resetWhatsNew(): void {
  known = null;
  loading = false;
}

function publish(status: WhatsNewOutput): void {
  known = status;
  for (const listener of listeners) listener(status);
}

function load(): void {
  if (loading) return;
  loading = true;
  void (async () => {
    try {
      publish(await api.system.whatsNew.get());
    } catch {
      // No answer, no entry: About still shows the running version.
    } finally {
      loading = false;
    }
  })();
}

export interface WhatsNew {
  /** Null until known, or when it could not be read. */
  status: WhatsNewOutput | null;
  /** Everything up to the running version is seen: the top-bar entry goes, here and elsewhere. */
  markSeen(): void;
}

/**
 * The release notes bundled with the running version and how many are new to this person since
 * they last looked (the server keeps that per person). Fetched once per page load.
 */
export function useWhatsNew(): WhatsNew {
  const [status, setStatus] = useState(known);
  useEffect(() => {
    listeners.add(setStatus);
    if (known === null) load();
    else setStatus(known);
    return () => {
      listeners.delete(setStatus);
    };
  }, []);
  const markSeen = useCallback(() => {
    if (known === null || known.unseen === 0) return;
    // Gone at once; the server's answer follows. Should it fail, the entry is back next load.
    publish({ ...known, unseen: 0 });
    void api.system.whatsNew.seen().then(publish, () => {});
  }, []);
  return { status, markSeen };
}
