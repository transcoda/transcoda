// A remote worker's settings (docs/workers.md), from TRANSCODA_MODE=worker and the
// TRANSCODA_SERVER_URL / TRANSCODA_WORKER_* variables. config.ts reads the variables and calls
// `parseWorkerConfig`; worker/ runs the worker.

/** How a worker reaches its server and how much it takes on. The token is never logged. */
export interface WorkerConfig {
  /** TRANSCODA_SERVER_URL: the server's origin (no path, no trailing slash). */
  serverUrl: string;
  /** Plain `http:` to a host other than this one: the token and the media cross the network in the clear. */
  plainHttp: boolean;
  /** TRANSCODA_WORKER_TOKEN, or the file TRANSCODA_WORKER_TOKEN_FILE names. */
  token: string;
  /** TRANSCODA_WORKER_NAME: shown in the server's log only; null when unset. */
  name: string | null;
  /** TRANSCODA_WORKER_MAX_SLOTS: at most this many encodes at once; null: what it probes. */
  maxSlots: number | null;
}

/** The raw values, as config.ts reads them. */
export interface WorkerEnv {
  mode: string | undefined;
  serverUrl: string | undefined;
  token: string | undefined;
  tokenFile: string | undefined;
  name: string | undefined;
  maxSlots: string | undefined;
}

const blank = (v: string | undefined) => v === undefined || v.trim() === '';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseServerUrl(raw: string | undefined): { serverUrl: string; plainHttp: boolean } {
  if (blank(raw)) throw new Error('TRANSCODA_SERVER_URL is required in worker mode');
  let url: URL;
  try {
    url = new URL((raw as string).trim());
  } catch {
    throw new Error('TRANSCODA_SERVER_URL must be a URL such as https://transcoda.example:8080');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('TRANSCODA_SERVER_URL must start with http:// or https://');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error('TRANSCODA_SERVER_URL must not hold a user, a password, a query or a fragment');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error('TRANSCODA_SERVER_URL must be the server origin, without a path');
  }
  return {
    serverUrl: url.origin,
    plainHttp: url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname),
  };
}

function parseToken(env: WorkerEnv, readFile: (path: string) => string): string {
  const inline = !blank(env.token);
  const file = !blank(env.tokenFile);
  if (inline && file) {
    throw new Error('set TRANSCODA_WORKER_TOKEN or TRANSCODA_WORKER_TOKEN_FILE, not both');
  }
  if (inline) return (env.token as string).trim();
  if (!file) {
    throw new Error(
      'TRANSCODA_WORKER_TOKEN or TRANSCODA_WORKER_TOKEN_FILE is required in worker mode',
    );
  }
  const path = (env.tokenFile as string).trim();
  if (!path.startsWith('/'))
    throw new Error('TRANSCODA_WORKER_TOKEN_FILE must be an absolute path');
  let token: string;
  try {
    token = readFile(path).trim();
  } catch {
    throw new Error('TRANSCODA_WORKER_TOKEN_FILE could not be read');
  }
  if (token === '') throw new Error('TRANSCODA_WORKER_TOKEN_FILE is empty');
  return token;
}

/** Every value is checked here; a bad one stops the worker at start. Never echoes the token. */
export function parseWorkerConfig(
  env: WorkerEnv,
  readFile: (path: string) => string,
): WorkerConfig | null {
  const mode = env.mode?.trim().toLowerCase() ?? '';
  if (mode === '' || mode === 'server') return null;
  if (mode !== 'worker') throw new Error('TRANSCODA_MODE must be server or worker');
  const name = blank(env.name) ? null : (env.name as string).trim();
  if (name !== null && !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name)) {
    throw new Error(
      'TRANSCODA_WORKER_NAME must be up to 64 letters, digits, spaces, dots, dashes or underscores',
    );
  }
  let maxSlots: number | null = null;
  if (!blank(env.maxSlots)) {
    const v = (env.maxSlots as string).trim();
    if (!/^\d{1,2}$/.test(v) || Number(v) < 1 || Number(v) > 64) {
      throw new Error('TRANSCODA_WORKER_MAX_SLOTS must be a whole number from 1 to 64');
    }
    maxSlots = Number(v);
  }
  return { ...parseServerUrl(env.serverUrl), token: parseToken(env, readFile), name, maxSlots };
}
