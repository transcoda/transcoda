// Jobs held until their result has room to wait for approval: the scheduler passes them over,
// lets them go (in queue order, while the room covers them, the first one keeping its room from
// the ones behind it) when room frees up, lets them go when their workflow changes, and never loops.
import { emptyGraph } from '@transcoda/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { deleteApproval, insertApproval, updateJob } from '../../db/repos/jobs/jobs.ts';
import { updateLibrary } from '../../db/repos/libraries.ts';
import { insertRun } from '../../db/repos/runs.ts';
import { appendVersion, setActiveVersion } from '../../db/repos/workflows.ts';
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
// The jobs' workflow runs the version they were held under (`job` builds them on w1 v1), and r2 is
// an automatic run of l1 (its jobs wait for the library's run hours; r1's never do).
beforeEach(() => {
  setActiveVersion(db, 'w1', 1, 'u', now(), null);
  insertRun(
    db,
    {
      id: 'r2',
      libraryId: 'l1',
      workflowId: 'w1',
      workflowVersion: 1,
      requestedPath: '/lib',
      dryRun: false,
      testEncode: false,
      force: false,
      createdBy: 'u',
      source: 'library',
    },
    now(),
  );
});

/** l1's run hours: 22:00 to 23:00 UTC only, so closed at the test's 12:01:40. */
const closeL1 = () =>
  updateLibrary(
    db,
    'l1',
    { runHours: { enabled: true, perDay: false, every: [22], days: [[], [], [], [], [], [], []] } },
    now(),
  );

const LIMIT = 1000;

/** A scheduler sharing `room` with the test, as the engine shares it with the pipeline. */
function withRoom(): ApprovalRoom {
  const room = new ApprovalRoom(db, LIMIT);
  setScheduler(
    new Scheduler({ db, executor, events, now, log, approvalRoom: room, timeZone: 'UTC' }),
  );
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

const held = (id: string, bytes: number, queuedAt: number, runId = 'r1') => {
  job(id, { queuedAt, runId });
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

describe('ApprovalRoom.freeFor: the first held job keeps its room from the jobs behind it', () => {
  it('a job behind it sees the room less its need; a job ahead of it, or with none held ahead, the room as it is', () => {
    const room = new ApprovalRoom(db, LIMIT);
    park('p', 600);
    held('big', 700, 2);
    held('next', 100, 3);
    job('older', { queuedAt: 1 });
    job('urgent', { queuedAt: 5, priority: 1 });
    job('newer', { queuedAt: 4 });
    expect(room.free()).toBe(400);
    // Behind it in queue order: 700 of the 400 are kept for it.
    expect(room.freeFor('newer')).toBe(-300);
    expect(room.freeFor('next')).toBe(-300);
    // Ahead of it (queued earlier, or a higher priority): nothing is kept from them.
    expect(room.freeFor('older')).toBe(400);
    expect(room.freeFor('urgent')).toBe(400);
    expect(room.freeFor('big')).toBe(400);
  });

  it('a held job that is paused, passed over for run hours or larger than the limit keeps nothing', () => {
    const room = new ApprovalRoom(db, LIMIT);
    park('p', 600);
    held('big', 700, 1, 'r2');
    job('newer', { queuedAt: 4 });
    updateJob(db, 'big', { paused: true }, now());
    expect(room.freeFor('newer')).toBe(400);
    updateJob(db, 'big', { paused: false }, now());
    // Its library's run hours are closed (an automatic job): it does not go, nor keep room.
    room.passOver(() => ['l1']);
    expect(room.freeFor('newer')).toBe(400);
    room.passOver(() => []);
    expect(room.freeFor('newer')).toBe(-300);
    // The limit went below its need (a restart with a lower one): it never waits, so keeps nothing.
    expect(new ApprovalRoom(db, 650).freeFor('newer')).toBe(50);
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
    // 200 free: h1 (300) is first and waits; the 200 is kept for it, so h3 (200) waits too.
    expect(executor.prepareOrder).toEqual([]);
    expect(row('h3').approvalRoomBytes).toBe(200);

    // The parked result is answered: 1000 free covers all three (300 + 400 + 200).
    deleteApproval(db, 'p');
    room.freed();
    await flush();
    // All go back to the queue; h3 waits for a free prep worker (h1 and h2 take both).
    expect(executor.prepareOrder).toEqual(['h1', 'h2']);
    expect(['h1', 'h2', 'h3'].map((id) => row(id).approvalRoomBytes)).toEqual([null, null, null]);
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

  it('a large held job is not passed over by smaller ones: room it waits for is kept for it (#342)', async () => {
    const room = withRoom();
    park('p1', 300);
    park('p2', 300);
    held('big', 700, 1);
    held('small', 100, 2);
    scheduler.start();
    await flush();
    // 400 free: enough for small, but big is first in line and needs 700. Nobody goes.
    expect(executor.prepareOrder).toEqual([]);
    expect(row('small').approvalRoomBytes).toBe(100);
    // A new job behind them sees the room kept too (prepare would hold it by the same rule).
    job('newer', { queuedAt: 3 });
    expect(mustWaitForRoom(100, room.freeFor('newer'), LIMIT)).toBe(true);

    // One result is answered: 700 free covers big, and nothing is left for small.
    deleteApproval(db, 'p1');
    room.freed();
    await flush();
    expect(executor.prepareOrder).toEqual(['big', 'newer']);
    expect(row('big').approvalRoomBytes).toBeNull();
    expect(row('small').approvalRoomBytes).toBe(100);
  });

  it('a held job behind the first one goes when the room left after the first one covers it', async () => {
    const room = withRoom();
    park('p', 100);
    held('big', 700, 1);
    held('small', 100, 2);
    scheduler.start();
    await flush();
    // 900 free: big takes 700, small fits in the 200 left.
    expect(executor.prepareOrder).toEqual(['big', 'small']);
    expect(room.free()).toBe(900);
  });

  it('the first held job keeps nothing once it is paused or canceled: the jobs behind it go', async () => {
    withRoom();
    park('p', 600);
    held('big', 700, 1);
    held('mid', 800, 2);
    held('small', 100, 3);
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual([]);
    // Paused, big keeps nothing; mid (800) is first now and keeps the 400 from small.
    expect(scheduler.pauseJob('big')).toBe('ok');
    await flush();
    expect(executor.prepareOrder).toEqual([]);
    expect(scheduler.cancelJob('mid')).toBe('ok');
    await flush();
    expect(executor.prepareOrder).toEqual(['small']);
    expect(row('big')).toMatchObject({ paused: true, approvalRoomBytes: 700 });
  });

  it('a held job whose library’s run hours close keeps nothing while they are closed', async () => {
    withRoom();
    park('p', 600);
    held('big', 700, 1, 'r2');
    // A manual run's job: run hours never hold it.
    held('small', 100, 2);
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual([]);
    closeL1();
    scheduler.tick();
    await flush();
    expect(executor.prepareOrder).toEqual(['small']);
  });
});

describe('Scheduler: held jobs whose workflow changed', () => {
  const v2 = () => {
    appendVersion(
      db,
      {
        workflowId: 'w1',
        baseVersion: 1,
        graph: emptyGraph('workflow'),
        note: null,
        createdBy: 'u',
      },
      now(),
    );
    setActiveVersion(db, 'w1', 2, 'u', now(), null);
  };

  it('a new active version lets its held jobs go, paused or not, to be prepared again under it', async () => {
    withRoom();
    park('p', LIMIT);
    held('h', 500, 1);
    held('paused', 500, 2);
    updateJob(db, 'paused', { paused: true }, now());
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual([]);

    v2();
    scheduler.releaseRoomHolds();
    await flush();
    // No room freed: they go because the version they were held under no longer runs.
    expect(executor.prepareOrder).toEqual(['h']);
    expect(row('paused')).toMatchObject({ paused: true, approvalRoomBytes: null });

    // Prepared under v2 it still does not fit: held again (now under v2), and it stays held.
    updateJob(db, 'h', { workflowVersion: 2 }, now());
    executor.requeueFromPrepare('h', {
      requeue: { reason: 'waiting for room for approval', approvalRoomBytes: 500 },
    });
    await flush();
    scheduler.releaseRoomHolds();
    await flush();
    expect(executor.prepareOrder).toEqual(['h']);
    expect(row('h')).toMatchObject({ state: 'queued', approvalRoomBytes: 500 });
  });

  it('at start, a held job whose workflow is no longer active goes back to the queue', async () => {
    withRoom();
    park('p', LIMIT);
    held('h', 500, 1);
    db.prepare(
      'UPDATE workflows SET active_version = NULL, activated_at = NULL, activated_by = NULL',
    ).run();
    scheduler.start();
    await flush();
    expect(executor.prepareOrder).toEqual(['h']);
  });
});
