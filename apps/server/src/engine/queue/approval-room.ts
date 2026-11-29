// The room for results waiting for approval (`TRANSCODA_APPROVAL_MAX_GB`; docs/dev/engine.md,
// "Approval"): what the parked results take, plus what the jobs on their way to an Approval step
// expect to park (their claims, in memory). A job that would not fit waits in the queue, held,
// and the scheduler lets it run again once results are answered and room frees up. The first held
// job in queue order keeps the room it needs from the jobs behind it, so a large result is not
// passed over for ever by a stream of small ones.
import type { Database } from '../../db/open.ts';
import {
  parkedBytes,
  roomHeldAhead,
  roomHeldJobs,
  staleRoomHolds,
} from '../../db/repos/jobs/jobs.ts';
import type { Logger } from '../../platform/logger.ts';

export class ApprovalRoom {
  /** Job id → the bytes it expects to park; dropped once it parks or leaves the scheduler. */
  private readonly claims = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  /** The libraries whose automatic jobs are passed over for their run hours (the scheduler's). */
  private closedLibraries: () => readonly string[] = () => [];

  constructor(
    private readonly db: Database,
    /** `TRANSCODA_APPROVAL_MAX_GB` in bytes. */
    readonly limitBytes: number,
    private readonly log?: Logger,
  ) {}

  /**
   * The bytes still free for a result: the limit less the parked results and every claim but
   * `jobId`'s own. Negative when the claims already go past the limit.
   */
  free(jobId?: string): number {
    let claimed = 0;
    for (const [id, bytes] of this.claims) if (id !== jobId) claimed += bytes;
    return this.limitBytes - parkedBytes(this.db) - claimed;
  }

  /** `jobId` expects to park about `bytes`: the other jobs count it as taken until it settles. */
  claim(jobId: string, bytes: number): void {
    this.claims.set(jobId, Math.max(0, bytes));
  }

  /** Drops `jobId`'s claim (it parked, or it left); the listeners hear of it when it had one. */
  settle(jobId: string): void {
    if (this.claims.delete(jobId)) this.freed();
  }

  /** Room may have freed up (a parked result went, or a claim did): tells the listeners. */
  freed(): void {
    for (const fn of this.listeners) fn();
  }

  onFreed(fn: () => void): void {
    this.listeners.add(fn);
  }

  /** Where the held jobs passed over for their library's run hours come from (the scheduler). */
  passOver(closedLibraries: () => readonly string[]): void {
    this.closedLibraries = closedLibraries;
  }

  /**
   * The room `jobId` may take before encoding: {@link free} less what the first held job ahead of
   * it in queue order needs (docs/dev/engine.md, "Approval"). That job is the next to go once room
   * frees up, so the jobs behind it never take the room it waits for; a job ahead of it, or one
   * with no held job ahead, sees the room as it is. The same rule as {@link release}.
   */
  freeFor(jobId: string): number {
    const reserved = roomHeldAhead(this.db, jobId, this.limitBytes, this.closedLibraries());
    return this.free(jobId) - (reserved ?? 0);
  }

  /**
   * Lets the held jobs go back to the queue (`letGo` clears a job's hold), in queue order, while
   * the room free now covers them, each counted against the rest. The first one it does not cover
   * keeps its room from the ones behind it: they go only when what is left after it covers them
   * ({@link freeFor}, so prepare decides the same). Jobs of libraries whose run hours are closed,
   * and paused jobs, are passed over and keep nothing. The scheduler runs it when room frees up,
   * when it starts, when a job is held and whenever the first held job may have changed. A job let
   * go claims its room when it is prepared, or is held again by the same rule
   * ({@link mustWaitForRoom}): no loop. Returns how many went.
   */
  release(letGo: (jobId: string) => boolean): number {
    let free = this.free();
    let reserved: number | null = null;
    let released = 0;
    for (const { id, needBytes } of roomHeldJobs(this.db, this.closedLibraries())) {
      if (mustWaitForRoom(needBytes, free - (reserved ?? 0), this.limitBytes)) {
        // The first job left waiting keeps its room; the others behind it keep none.
        reserved ??= needBytes;
        continue;
      }
      free -= needBytes;
      // Its reason stays until it runs: it says why it waited.
      if (letGo(id)) released += 1;
    }
    if (released > 0)
      this.log?.info({ msg: 'jobs held for approval room go back to the queue', released });
    return released;
  }

  /**
   * Lets go the held jobs whose workflow changed since they were held ({@link staleRoomHolds}): a
   * new version may reach no Approval before a write, so the job is prepared again and held again
   * only if it still needs the room. The scheduler runs it with {@link release}, so a workflow
   * activated, deactivated or deleted (and a start-up) clears them. Returns how many went.
   */
  releaseStale(letGo: (jobId: string) => boolean): number {
    let released = 0;
    for (const id of staleRoomHolds(this.db)) if (letGo(id)) released += 1;
    if (released > 0)
      this.log?.info({ msg: 'held jobs whose workflow changed go back to the queue', released });
    return released;
  }
}

/**
 * Whether a result of about `needBytes` must wait for room that has `freeBytes` free: when nothing
 * is free, or when it needs more than is free. A need past the whole limit never waits on an
 * estimate (no amount of waiting makes room for it): the encode measures it.
 */
export function mustWaitForRoom(needBytes: number, freeBytes: number, limitBytes: number): boolean {
  if (needBytes > limitBytes) return false;
  return freeBytes <= 0 || needBytes > freeBytes;
}
