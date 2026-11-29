// Where the web UI's error reports go besides the server log: a sink is off unless its environment
// variable names it. Each one gets exactly what the `client_error` line holds (scrubbed, its stack
// resolved), only for lines the log throttle lets through, and posts it in the background with
// HttpDelivery: a short timeout, no retry, failures logged once.
import type { ClientErrorEvent } from '@transcoda/shared';
import type { Logger } from '../../platform/logger.ts';

/** One report as the `client_error` log line has it, and when the server took it. */
export interface ClientErrorReport extends ClientErrorEvent {
  receivedAt: Date;
}

export interface ClientErrorSink {
  /** Hands the report on in the background: never throws and never makes the request wait. */
  send(report: ClientErrorReport): void;
}

/** How long one post may take before it is given up. */
const SINK_TIMEOUT_MS = 5_000;

/** After a 429 without a usable `Retry-After`, nothing is posted for this long. */
const DEFAULT_PAUSE_MS = 60_000;
const MAX_PAUSE_MS = 3_600_000;

interface HttpDeliveryOptions {
  /** What log lines call the far end (`error tracker`). */
  name: string;
  /** `host[:port]`, for log lines; never a URL with a key in it. */
  host: string;
  log: Logger;
  now: () => number;
  timeoutMs?: number;
}

/** `Retry-After` in seconds, as a pause in ms (an HTTP date or nonsense: the default). */
function pauseFor(retryAfter: string | null): number {
  const s = retryAfter !== null && /^\d{1,7}$/.test(retryAfter.trim()) ? Number(retryAfter) : null;
  return s === null ? DEFAULT_PAUSE_MS : Math.min(s * 1000, MAX_PAUSE_MS);
}

function reasonOf(err: unknown): string {
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return 'timeout';
  }
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === 'string' ? cause.code : 'network error';
}

/**
 * Posts one request per call, each once. The first failure (a timeout, a refused connection, a
 * status other than 2xx) is logged; later ones are not, until a post succeeds again, which is
 * logged too. A 429 pauses posting for its `Retry-After`. Redirects are not followed, so the
 * request and its key go to the configured host only.
 */
export class HttpDelivery {
  private failing = false;
  private pausedUntil = Number.NEGATIVE_INFINITY;
  private readonly timeoutMs: number;

  constructor(private readonly opts: HttpDeliveryOptions) {
    this.timeoutMs = opts.timeoutMs ?? SINK_TIMEOUT_MS;
  }

  /** Settles when the attempt ends, true when the far end took it (2xx); never rejects. */
  async post(url: string, headers: Record<string, string>, body: string): Promise<boolean> {
    if (this.opts.now() < this.pausedUntil) return false;
    let problem: { status: number } | { reason: string } | null = null;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 429)
        this.pausedUntil = this.opts.now() + pauseFor(res.headers.get('retry-after'));
      if (res.status < 200 || res.status > 299) problem = { status: res.status };
    } catch (err) {
      problem = { reason: reasonOf(err) };
    }
    const { name, host, log } = this.opts;
    if (problem !== null && !this.failing) {
      this.failing = true;
      log.warn({
        msg: `client_error not forwarded to the ${name}; further failures are not logged until one gets through`,
        host,
        ...problem,
      });
    } else if (problem === null && this.failing) {
      this.failing = false;
      log.info({ msg: `client_error forwarding to the ${name} works again`, host });
    }
    return problem === null;
  }
}
