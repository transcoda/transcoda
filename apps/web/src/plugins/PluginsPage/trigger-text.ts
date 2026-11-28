import type { PluginDetail } from '@transcoda/contract';

type Trigger = PluginDetail['triggers'][number];

/**
 * The webhook URL to paste into Sonarr or Radarr: the server's, from TRANSCODA_PUBLIC_URL, else
 * this page's origin plus the trigger's path (`fromPage`, so the page can say it was guessed: the
 * address the browser uses is not always one the other app can reach).
 */
export function triggerUrl(t: Trigger, origin: string): { url: string; fromPage: boolean } {
  return t.url === null
    ? { url: `${origin}${t.path}`, fromPage: true }
    : { url: t.url, fromPage: false };
}

/** How the caller sends its API token, in words; null when this Transcoda cannot call it at all. */
export function triggerAuthText(t: Trigger): string | null {
  if (t.auth === null) return null;
  return t.auth.kind === 'basic'
    ? 'Basic auth: any user name, the API token as the password'
    : `The API token in the ${t.auth.header} header`;
}
