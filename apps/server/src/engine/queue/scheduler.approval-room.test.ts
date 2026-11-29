// Jobs held until their result has room to wait for approval: the scheduler passes them over,
// lets them go (in queue order, while the room covers them) when room frees up, and never loops.
import { describe, expect, it } from 'vitest';
import { deleteApproval, insertApproval, updateJob } from '../../db/repos/jobs/jobs.ts';
import { ApprovalRoom, mustWaitForRoom } from './approval-room.ts';
import { type ExecuteOutcome, Scheduler } from './scheduler.ts';
import {
  db,
  events,
  executor,
  flush,
  job,
  log,
  now,
  row,
  scheduler,
  setScheduler,
  useScheduler,
} from './testing/scheduler.ts';

useScheduler();

const LIMIT = 1000;

/** A scheduler sharing `room` with the test, as the engine shares it with the pipeline. */
function withRoom(): ApprovalRoom {
  const room = new ApprovalRoom(db, LIMIT);
  setScheduler(new Scheduler({ db, executor, events, now, log, approvalRoom: room }));
  return room;
}

/** A result of `bytes` parked for job `id` (a job in `verifying`). */
function park(id: string, bytes: number): void {
  job(id, { state: 'verifying' });
  insertApproval(db, {
    jobId: id,
    nodeId: 'ap',
    parkedAt: now().toISOString(),
    expiresAt: now().toISOString(),
    beforeBytes: bytes * 2,
    afterBytes: bytes,
    plan: null,
    outputProbe: null,
  });
}

const held = (id: string, bytes: number, queuedAt: number) => {
  job(id, { queuedAt });
  updateJob(db, id, { approvalRoomBytes: bytes, reason: 'waiting for room for approval' }, now());
};

describe('mustWaitForRoom', () => {
  it('waits when nothing is free or the need is larger than what is; never on a need past the limit', () => {
    expect(mustWaitForRoom(100, 0, LIMIT)).toBe(true);
    expect(mustWaitForRoom(0, 0, LIMIT)).toBe(true);
    expect(mustWaitForRoom(0, -5, LIMIT)).toBe(true);
    expect(mustWaitForRoom(300, 200, LIMIT)).toBe(true);
    expect(mustWaitForRoom(200, 200, LIMIT)).toBe(false);
    expect(mustWaitForRoom(0, 1, LIMIT)).toBe(false);
    // No amount of waiting makes room for it: it is encoded and measured.
    expect(mustWaitForRoom(LIMIT + 1, 0, LIMIT)).toBe(false);
  });
});

describe('ApprovalRoom', () => {
  it('free counts the parked results and the other jobs’ claims; settling a claim frees it', () => {
    const room = new ApprovalRoom(db, LIMIT);
    let freed = 0;
    room.onFreed(() => {
      freed += 1;
    });
    park('p', 300);
    expect(room.free()).toBe(700);
    room.claim('a', 200);
    expect(room.free()).toBe(500);
    // A job's own claim does not count against itself.
    expect(room.free('a')).toBe(700);
    room.settle('a');
    expect(room.free()).toBe(700);
    expect(freed).toBe(1);
    // Nothing to settle: nobody is told.
    room.settle('a');
    expect(freed).toBe(1);
  });
});

describe('Scheduler: jobs held for approval room', () => {
  it('passes a held job over: the jobs behind it run', async () => {
    withRoom();
    park('p', LIMIT);
    held('h', 500, 1);
    job('b', { queuedAt: 2 });
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual(['b']);
    expect(row('h')).toMatchObject({ state: 'queued', approvalRoomBytes: 500 });
  });

  it('lets held jobs go once room frees up, in queue order and only as many as it covers', async () => {
    const room = withRoom();
    park('p', 800);
    held('h1', 300, 1);
    held('h2', 400, 2);
    held('h3', 200, 3);
    scheduler.start();
    await flush();
    // 200 free: h1 (300) and h2 (400) wait; h3 (200) fits and goes.
    expect(executor.prepareOrder).toEqual(['h3']);
    expect(row('h1').approvalRoomBytes).toBe(300);

    // The parked result is answered: 1000 free, less h3's 200 when it claims its room.
    room.claim('h3', 200);
    deleteApproval(db, 'p');
    room.freed();
    await flush();
    // Both go back to the queue; h2 waits for a free prep worker (h3 and h1 take both).
    expect(executor.prepareOrder).toEqual(['h3', 'h1']);
    expect(row('h1').approvalRoomBytes).toBeNull();
    expect(row('h2').approvalRoomBytes).toBeNull();
  });

  it('a job held again for want of room stays held until room frees up: no loop', async () => {
    const room = withRoom();
    park('p', 900);
    job('a', { queuedAt: 1 });
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual(['a']);
    // Prepare found no room for its 500 (100 free): it goes back to the queue, held.
    const outcome: ExecuteOutcome = {
      requeue: { reason: 'waiting for room for approval', approvalRoomBytes: 500 },
    };
    executor.requeueFromPrepare('a', outcome);
    await flush();
    expect(row('a')).toMatchObject({
      state: 'queued',
      approvalRoomBytes: 500,
      reason: 'waiting for room for approval',
    });
    expect(executor.prepareOrder).toEqual(['a']);
    // Room that still does not cover it changes nothing.
    room.freed();
    await flush();
    expect(executor.prepareOrder).toEqual(['a']);

    deleteApproval(db, 'p');
    room.freed();
    await flush();
    expect(executor.prepareOrder).toEqual(['a', 'a']);
    expect(row('a')).toMatchObject({ state: 'probing', approvalRoomBytes: null });
  });

  it('a dropped claim (its job parked or left) lets the job held for it go', async () => {
    const room = withRoom();
    held('h', 600, 1);
    room.claim('a', 600);
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual([]);
    room.settle('a');
    await flush();
    expect(executor.prepareOrder).toEqual(['h']);
  });

  it('a paused held job is passed over until it is resumed', async () => {
    withRoom();
    held('h', 100, 1);
    updateJob(db, 'h', { paused: true }, now());
    scheduler.start();
    await flush();
    expect(row('h').approvalRoomBytes).toBe(100);
    expect(scheduler.resumeJob('h')).toBe('ok');
    await flush();
    expect(executor.prepareOrder).toEqual(['h']);
  });

  it('without a room (no limit given) no job is ever let go: held rows stay as they are', async () => {
    held('h', 100, 1);
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual([]);
    expect(row('h').approvalRoomBytes).toBe(100);
  });
});
