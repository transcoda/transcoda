/**
 * A server-wide budget for the response bytes the fetch proxy holds in memory, shared by every
 * plugin's `FetchProxy` (docs/dev/plugins-host.md, "Secrets and the fetch proxy"). Each proxy caps
 * one response at `fetchBodyBytes`; this caps all of them together, so several plugins fetching
 * large bodies at once cannot take the server's memory.
 *
 * Bytes are taken as a response arrives (all at once when it declares its length) and given back
 * when the result has been built. A request that does not fit waits in one FIFO queue: the first
 * waiter is served first, so a large response is never starved by small ones. A wait is bounded by
 * `waitMs` (and the call's own deadline); past it the request fails with a reason that names the
 * budget.
 */

/** TRANSCODA_PLUGIN_FETCH_BUDGET_MB's default, in bytes. */
export const DEFAULT_FETCH_BUDGET_BYTES = 64_000_000;
/** How long a response waits for room in the budget before it fails. */
export const FETCH_BUDGET_WAIT_MS = 10_000;

export class FetchBudgetError extends Error {}

interface Waiter {
  bytes: number;
  grant: () => void;
}

const mb = (bytes: number): string =>
  bytes >= 1_000_000 ? `${Math.round(bytes / 100_000) / 10} MB` : `${bytes} bytes`;

export class FetchBudget {
  private used = 0;
  private readonly queue: Waiter[] = [];

  constructor(
    readonly totalBytes: number = DEFAULT_FETCH_BUDGET_BYTES,
    private readonly waitMs: number = FETCH_BUDGET_WAIT_MS,
  ) {}

  /** Bytes held now (tests and diagnostics). */
  get inUse(): number {
    return this.used;
  }

  /**
   * Takes `bytes` now when they fit and nobody is waiting ahead; otherwise waits in line. `held` is
   * what the caller already holds: a response that could never fit fails at once. Rejects with
   * `FetchBudgetError` after `waitMs`, or with `abortError` when `signal` fires.
   */
  acquire(
    bytes: number,
    held: number,
    signal: AbortSignal,
    abortError: () => Error,
  ): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    if (held + bytes > this.totalBytes) {
      return Promise.reject(
        new FetchBudgetError(
          `response larger than the server's plugin fetch budget (${mb(this.totalBytes)}, TRANSCODA_PLUGIN_FETCH_BUDGET_MB)`,
        ),
      );
    }
    if (this.queue.length === 0 && this.used + bytes <= this.totalBytes) {
      this.used += bytes;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        const i = this.queue.indexOf(waiter);
        if (i >= 0) this.queue.splice(i, 1);
      };
      const waiter: Waiter = {
        bytes,
        grant: () => {
          leave();
          resolve();
        },
      };
      const onAbort = () => {
        leave();
        reject(abortError());
        this.drain();
      };
      const timer = setTimeout(() => {
        leave();
        reject(
          new FetchBudgetError(
            `the server's plugin fetch budget (${mb(this.totalBytes)}, TRANSCODA_PLUGIN_FETCH_BUDGET_MB) stayed full for ${this.waitMs / 1000} s; other plugins are fetching large responses, try again later`,
          ),
        );
        // The head of the line gave up: whoever is next may fit now.
        this.drain();
      }, this.waitMs);
      this.queue.push(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Gives bytes back and serves the waiters that now fit, in order. */
  release(bytes: number): void {
    if (bytes <= 0) return;
    this.used = Math.max(0, this.used - bytes);
    this.drain();
  }

  private drain(): void {
    for (;;) {
      const head = this.queue[0];
      if (!head || this.used + head.bytes > this.totalBytes) return;
      this.used += head.bytes;
      head.grant();
    }
  }
}
