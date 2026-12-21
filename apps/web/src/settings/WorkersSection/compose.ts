// The compose file Settings → Workers shows with a new worker's token (docs/workers.md).

/**
 * The image tag a worker runs: this server's version, which a worker must match exactly. A
 * development build (`0.14.0-dev+abc1234`) is published only as `main`.
 */
export function imageTagOf(version: string): string {
  return /-dev\b/.test(version) ? 'main' : version;
}

/** A YAML double-quoted scalar: a name or URL never needs more, but it must not leave the line. */
function quoted(value: string): string {
  let out = '';
  for (const c of value) {
    if (c.charCodeAt(0) < 0x20) continue;
    out += c === '\\' || c === '"' ? `\\${c}` : c;
  }
  return `"${out}"`;
}

/** Is the server reached over plain HTTP? Then a worker's token and files cross the network unencrypted. */
export function isPlainHttp(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return url.protocol === 'http:';
}

/**
 * A `compose.yaml` for the worker: the same image as this server, its token, a scratch folder and
 * the worker's own health check.
 */
export function composeSnippet(w: {
  name: string;
  token: string;
  serverUrl: string;
  version: string;
}): string {
  return [
    'services:',
    '  transcoda-worker:',
    `    image: ghcr.io/transcoda/transcoda:${imageTagOf(w.version)}`,
    '    restart: unless-stopped',
    '    environment:',
    '      TRANSCODA_MODE: worker',
    `      TRANSCODA_SERVER_URL: ${quoted(w.serverUrl)}`,
    `      TRANSCODA_WORKER_TOKEN: ${quoted(w.token)}`,
    `      TRANSCODA_WORKER_NAME: ${quoted(w.name)}`,
    '    volumes:',
    '      # Scratch space for one encode at a time: the source and the result.',
    '      - ./scratch:/transcode',
    "    # Healthy while its calls to the server get through (the image's own check needs a web port).",
    '    healthcheck:',
    '      test: ["CMD", "node", "/app/server/main.js", "--worker-health"]',
    '      interval: 30s',
    '',
  ].join('\n');
}
