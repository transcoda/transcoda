// The DSN of a self-hosted GlitchTip or Sentry (`TRANSCODA_ERROR_TRACKER_DSN`). Here so config.ts
// can check it at start; http/client-errors/sentry.ts sends the web UI's error reports there.

/** Where the web UI's error reports are forwarded, read from a DSN. */
export interface ErrorTrackerTarget {
  /** `<scheme>://<host>[:port][/prefix]/api/<project id>/envelope/`. */
  envelopeUrl: string;
  /** The DSN's public key, sent in the `X-Sentry-Auth` header. Never logged. */
  publicKey: string;
  /** `host[:port]`, what log lines name. */
  host: string;
}

const KEY = /^[A-Za-z0-9]{1,128}$/;
const PROJECT_ID = /^\d{1,20}$/;

/**
 * A DSN as GlitchTip and Sentry show it, `https://<key>@<host>[:port][/prefix]/<project id>`.
 * http is allowed (a tracker on the local network often has no certificate). A legacy secret key
 * (`<key>:<secret>@`) is accepted and never sent. The error never repeats the value: it holds a key.
 */
export function parseErrorTrackerDsn(value: string): ErrorTrackerTarget {
  const bad = () =>
    new Error(
      'must be a DSN like https://<key>@<host>/<project id>, copied from the GlitchTip or Sentry project',
    );
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw bad();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw bad();
  if (url.search !== '' || url.hash !== '') throw bad();
  const key = url.username;
  if (!KEY.test(key)) throw bad();
  const segments = url.pathname.split('/').filter((s) => s !== '');
  const project = segments.pop();
  if (project === undefined || !PROJECT_ID.test(project)) throw bad();
  const prefix = segments.map((s) => `/${s}`).join('');
  return {
    envelopeUrl: `${url.protocol}//${url.host}${prefix}/api/${project}/envelope/`,
    publicKey: key,
    host: url.host,
  };
}
