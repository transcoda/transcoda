import crypto from 'node:crypto';
import type { SsoIntent } from '@transcoda/shared';

/** A sign-in on its way through the provider: what the callback needs to finish it. */
export interface PendingSignIn {
  intent: SsoIntent;
  /** SHA-256 (hex) of the `tcd_oidc` cookie the start set: the callback must bring that cookie. */
  bindingHash: string;
  nonce: string;
  codeVerifier: string;
  /** A same-origin path (`safeReturnTo`). */
  returnTo: string;
  /** `link`: the account that started it, which the callback's session must still be. */
  userId: string | null;
  /**
   * `invite`: the invite link's secret, used up at the callback. Kept only here, in memory, for
   * the sign-in's few minutes: it never travels in a URL.
   */
  linkToken: string | null;
}

interface Entry {
  pending: PendingSignIn;
  expiresAt: number;
}

export const STATE_TTL_MS = 10 * 60 * 1000;
export const STATE_MAX_ENTRIES = 1000;

const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

/**
 * Pending sign-ins, in memory, by the SHA-256 of their `state`. An entry lasts `STATE_TTL_MS` and
 * is used once: `take` deletes it whether or not the sign-in then works, so a replayed callback
 * finds nothing. At most `STATE_MAX_ENTRIES` are kept; when full, the oldest goes (its sign-in
 * fails as expired). A restart forgets them all, which is the same.
 */
export class OidcStateStore {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly now: () => Date,
    private readonly ttlMs = STATE_TTL_MS,
    private readonly max = STATE_MAX_ENTRIES,
  ) {}

  put(state: string, pending: PendingSignIn): void {
    this.prune();
    while (this.entries.size >= this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(sha256(state), { pending, expiresAt: this.now().getTime() + this.ttlMs });
  }

  /** The pending sign-in for `state`, removed; null when unknown, used or expired. */
  take(state: string): PendingSignIn | null {
    const key = sha256(state);
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    this.entries.delete(key);
    return entry.expiresAt > this.now().getTime() ? entry.pending : null;
  }

  size(): number {
    return this.entries.size;
  }

  private prune(): void {
    const now = this.now().getTime();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }
}
