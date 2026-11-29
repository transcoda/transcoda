// The webhook that gets one event per new web UI error group (`TRANSCODA_ERROR_WEBHOOK_URL`). Here so
// config.ts can check it at start; http/client-errors/webhook.ts posts to it.

/** Where error group events are posted, read from the URL. */
export interface ErrorWebhookTarget {
  /** The URL without its user and password. Its path and query may hold a secret: never logged. */
  url: string;
  /** `Basic …` from the URL's `user:password@`, or null. Never logged. */
  authorization: string | null;
  /** `host[:port]`, what log lines name. */
  host: string;
}

/**
 * An `http` or `https` URL (http is allowed: a relay on the local network often has no
 * certificate). A `user:password@` in it is sent as HTTP Basic auth, since fetch refuses a URL with
 * credentials. The error never repeats the value: a webhook URL often holds a secret.
 */
export function parseErrorWebhookUrl(value: string): ErrorWebhookTarget {
  const bad = () =>
    new Error(
      'must be an http or https URL, like https://relay.example.net/hooks/transcoda-errors',
    );
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw bad();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw bad();
  if (url.hostname === '' || url.hash !== '') throw bad();
  let authorization: string | null = null;
  if (url.username !== '' || url.password !== '') {
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
    url.username = '';
    url.password = '';
  }
  return { url: url.href, authorization, host: url.host };
}
