import { beforeEach, describe, expect, it } from 'vitest';
import type { EncodeSlot } from '../../capabilities/devices.ts';
import { updateJob } from '../../db/repos/jobs/jobs.ts';
import { pickSlot, Scheduler, type SlotFit } from './scheduler.ts';
import {
  cuda,
  db,
  events,
  executor,
  flush,
  INTEL_SLOT,
  INTEL_SLOT_2,
  job,
  log,
  NVIDIA_SLOT,
  newScheduler,
  now,
  qsv,
  REMOTE_CPU_SLOT,
  REMOTE_SLOT,
  row,
  scheduler,
  setScheduler,
  useScheduler,
} from './testing/scheduler.ts';

useScheduler();

describe('Scheduler with an NVIDIA and an Intel slot', () => {
  const nvidiaFirst = (): EncodeSlot[] => [NVIDIA_SLOT, INTEL_SLOT];
  const intelFirst = (): EncodeSlot[] => [INTEL_SLOT, NVIDIA_SLOT];
  /** The slot ids in status order, each with its job. */
  const holders = () => scheduler.status().encodeSlots.map((s) => [s.id, s.jobId]);

  beforeEach(async () => {
    await scheduler.stop();
    setScheduler(newScheduler(executor, nvidiaFirst));
  });

  it('one ready gpu job takes gpu:0', async () => {
    job('a', { queuedAt: 1 });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').device).toEqual(cuda(0));
  });

  it('two ready gpu jobs take one slot each', async () => {
    job('a', { queuedAt: 1 });
    job('b', { queuedAt: 2 });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    executor.ready('b', 'encode', 'gpu');
    await flush();
    expect(holders()).toEqual([
      ['gpu:0', 'a'],
      ['gpu:intel:0000:07:00.0', 'b'],
    ]);
  });

  it('an nvidia job waits for the NVIDIA slot; a gpu job behind it takes the free Intel slot', async () => {
    job('x', { queuedAt: 1 });
    job('a', { queuedAt: 2 });
    job('b', { queuedAt: 3 });
    scheduler.start();
    await flush();
    executor.ready('x', 'encode', 'gpu');
    await flush();
    expect(executor.exec('x').device).toEqual(cuda(0));
    executor.ready('a', 'encode', 'nvidia');
    await flush();
    // Only the Intel slot is free and a does not fit it: preparation goes on to b.
    expect(executor.executeOrder).toEqual(['x']);
    executor.ready('b', 'encode', 'gpu');
    await flush();
    expect(executor.executeOrder).toEqual(['x', 'b']);
    expect(executor.exec('b').device).toEqual(qsv('/dev/dri/renderD128'));
    executor.finish('x');
    await flush();
    expect(executor.executeOrder).toEqual(['x', 'b', 'a']);
    expect(executor.exec('a').device).toEqual(cuda(0));
  });

  it('with gpu:0 busy, the Intel slot free and only an nvidia job ready, another queued job is prepared', async () => {
    await scheduler.stop();
    setScheduler(
      new Scheduler({
        db,
        executor,
        events,
        now,
        log,
        prepWorkers: 1,
        encodeSlots: nvidiaFirst,
      }),
    );
    for (const [i, id] of ['x', 'q1', 'q2', 'a', 'b'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('x', 'encode', 'gpu');
    await flush();
    executor.ready('q1', 'quick');
    await flush();
    executor.ready('q2', 'quick'); // the quick lane has a job waiting
    await flush();
    executor.ready('a', 'encode', 'nvidia');
    await flush();
    expect(executor.executeOrder).toEqual(['x', 'q1']);
    expect(executor.prepareOrder).toEqual(['x', 'q1', 'q2', 'a', 'b']);
  });

  it('a software job takes the last free slot', async () => {
    job('a', { queuedAt: 1 });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'software');
    await flush();
    expect(executor.exec('a').device).toEqual(qsv('/dev/dri/renderD128'));
  });

  it('a paused job on the Intel slot gets it back after the order changes to Intel first', async () => {
    let slots = nvidiaFirst();
    await scheduler.stop();
    setScheduler(newScheduler(executor, () => slots));
    for (const [i, id] of ['x', 'a', 'c'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('x', 'encode', 'gpu');
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').device).toEqual(qsv('/dev/dri/renderD128'));
    scheduler.pauseJob('a');
    await flush();
    executor.ready('c', 'encode', 'gpu');
    await flush();
    expect(executor.exec('c').device).toEqual(qsv('/dev/dri/renderD128'));
    slots = intelFirst();
    scheduler.resumeJob('a');
    executor.finish('x'); // gpu:0 frees up; a's ffmpeg runs on the Intel GPU, so it waits
    await flush();
    expect(executor.exec('a').proc.signals).toEqual(['SIGSTOP']);
    executor.finish('c');
    await flush();
    expect(executor.exec('a').proc.signals).toEqual(['SIGSTOP', 'SIGCONT']);
    expect(holders()).toEqual([
      ['gpu:intel:0000:07:00.0', 'a'],
      ['gpu:0', null],
    ]);
  });

  it('with Intel first, a gpu job takes the Intel slot', async () => {
    await scheduler.stop();
    setScheduler(newScheduler(executor, intelFirst));
    job('a', { queuedAt: 1 });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').device).toEqual(qsv('/dev/dri/renderD128'));
  });

  it('a requeue after a GPU failure writes the failed GPUs, keeps the attempt, and the next grant skips that GPU', async () => {
    job('a', { queuedAt: 1 });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').device).toEqual(cuda(0));
    updateJob(db, 'a', { encodedOn: 'GPU 0' }, now());
    // Paused, the requeued row stays queued, so this checks requeue itself clears the GPU
    // (preparing clears it too).
    scheduler.pauseQueue();
    executor.exec('a').d.resolve({
      requeue: { reason: 'GPU 0 failed (x); trying another GPU', failedGpus: ['nvidia:0'] },
    });
    await flush();
    expect(row('a')).toMatchObject({
      state: 'queued',
      attempt: 1,
      reason: 'GPU 0 failed (x); trying another GPU',
      failedGpus: ['nvidia:0'],
      encodedOn: null,
    });
    scheduler.resumeQueue();
    await flush();
    expect(row('a').state).toBe('probing');
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.executeOrder).toEqual(['a', 'a']);
    expect(executor.exec('a').device).toEqual(qsv('/dev/dri/renderD128'));
  });

  it('a job that failed on every GPU it could take still runs: with only gpu:0 left it gets gpu:0', async () => {
    let slots = nvidiaFirst();
    await scheduler.stop();
    setScheduler(newScheduler(executor, () => slots));
    job('a', { queuedAt: 1 });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush();
    executor.exec('a').d.resolve({
      requeue: { reason: 'GPU 0 failed (x); trying another GPU', failedGpus: ['nvidia:0'] },
    });
    await flush();
    // Encoding device pinned to nvidia:0 while it waits: only gpu:0 is left.
    slots = [NVIDIA_SLOT];
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.executeOrder).toEqual(['a', 'a']);
    expect(executor.exec('a').device).toEqual(cuda(0));
  });

  it('a gpu job that failed on NVIDIA GPU 0 takes the Intel slot, and waits while only gpu:0 is free', async () => {
    job('a', { queuedAt: 1 });
    updateJob(db, 'a', { failedGpus: ['nvidia:0'] }, now());
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').device).toEqual(qsv('/dev/dri/renderD128'));

    // Only gpu:0 free: x holds the Intel slot.
    for (const [i, id] of ['x', 'b'].entries()) job(id, { queuedAt: 10 + i });
    executor.finish('a');
    await flush();
    executor.ready('x', 'encode', 'software');
    await flush();
    expect(executor.exec('x').device).toEqual(qsv('/dev/dri/renderD128'));
    updateJob(db, 'b', { failedGpus: ['nvidia:0'] }, now());
    executor.ready('b', 'encode', 'gpu');
    await flush();
    expect(executor.executeOrder).toEqual(['a', 'x']);
    expect(holders()).toEqual([
      ['gpu:0', null],
      ['gpu:intel:0000:07:00.0', 'x'],
    ]);
  });
});

describe('Scheduler with two slots on one Intel GPU', () => {
  const INTEL_1: EncodeSlot = { ...INTEL_SLOT, label: 'Intel Arc A310 · 07:00.0 (1)' };
  const slots = (): EncodeSlot[] => [NVIDIA_SLOT, INTEL_1, INTEL_SLOT_2];
  const intelOnly = (): EncodeSlot[] => [INTEL_1, INTEL_SLOT_2];
  const holders = () => scheduler.status().encodeSlots.map((s) => [s.id, s.jobId]);

  beforeEach(async () => {
    await scheduler.stop();
    setScheduler(newScheduler(executor, slots));
  });

  it('three ready gpu jobs run side by side, two of them on the Intel GPU', async () => {
    for (const [i, id] of ['a', 'b', 'c'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    executor.ready('b', 'encode', 'gpu');
    await flush(); // two prepare at once: c is prepared next
    executor.ready('c', 'encode', 'gpu');
    await flush();
    expect(holders()).toEqual([
      ['gpu:0', 'a'],
      ['gpu:intel:0000:07:00.0', 'b'],
      ['gpu:intel:0000:07:00.0#2', 'c'],
    ]);
    expect(executor.exec('b').device).toEqual(qsv('/dev/dri/renderD128'));
    expect(executor.exec('c').device).toEqual(qsv('/dev/dri/renderD128'));
  });

  it('two intel jobs take both Intel slots with the Intel GPU alone', async () => {
    await scheduler.stop();
    setScheduler(newScheduler(executor, intelOnly));
    for (const [i, id] of ['a', 'b'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'intel');
    executor.ready('b', 'encode', 'intel');
    await flush();
    expect(holders()).toEqual([
      ['gpu:intel:0000:07:00.0', 'a'],
      ['gpu:intel:0000:07:00.0#2', 'b'],
    ]);
  });

  it('a paused job on the second Intel slot gets that slot back, not the first', async () => {
    await scheduler.stop();
    setScheduler(newScheduler(executor, intelOnly));
    for (const [i, id] of ['a', 'b', 'c'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    executor.ready('b', 'encode', 'gpu');
    await flush();
    scheduler.pauseJob('b');
    await flush();
    executor.ready('c', 'encode', 'gpu');
    await flush();
    expect(holders()).toEqual([
      ['gpu:intel:0000:07:00.0', 'a'],
      ['gpu:intel:0000:07:00.0#2', 'c'],
    ]);
    scheduler.resumeJob('b');
    executor.finish('a'); // the first slot frees up; b's slot is still c's, so b waits
    await flush();
    expect(executor.exec('b').proc.signals).toEqual(['SIGSTOP']);
    expect(holders()).toEqual([
      ['gpu:intel:0000:07:00.0', null],
      ['gpu:intel:0000:07:00.0#2', 'c'],
    ]);
    executor.finish('c');
    await flush();
    expect(executor.exec('b').proc.signals).toEqual(['SIGSTOP', 'SIGCONT']);
    expect(holders()).toEqual([
      ['gpu:intel:0000:07:00.0', null],
      ['gpu:intel:0000:07:00.0#2', 'b'],
    ]);
  });

  it('a job that failed on the Intel GPU skips both of its slots', async () => {
    for (const [i, id] of ['x', 'a'].entries()) job(id, { queuedAt: i });
    updateJob(db, 'a', { failedGpus: ['intel:0000:07:00.0'] }, now());
    scheduler.start();
    await flush();
    executor.ready('x', 'encode', 'gpu');
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush();
    // Both Intel slots are free, yet a waits for the NVIDIA GPU.
    expect(executor.executeOrder).toEqual(['x']);
    executor.finish('x');
    await flush();
    expect(executor.executeOrder).toEqual(['x', 'a']);
    expect(executor.exec('a').device).toEqual(cuda(0));
  });
});

describe('Scheduler with a remote worker', () => {
  const holders = () => scheduler.status().encodeSlots.map((s) => [s.id, s.jobId]);
  let slots: EncodeSlot[];

  beforeEach(async () => {
    await scheduler.stop();
    slots = [NVIDIA_SLOT, REMOTE_SLOT, REMOTE_CPU_SLOT];
    setScheduler(newScheduler(executor, () => slots));
  });

  it("local slots first: a gpu job takes gpu:0, the next one the worker's GPU", async () => {
    for (const [i, id] of ['a', 'b'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    executor.ready('b', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').slot).toBe(NVIDIA_SLOT);
    expect(executor.exec('b').slot).toBe(REMOTE_SLOT);
    expect(holders()).toEqual([
      ['gpu:0', 'a'],
      ['worker:k1/encode', 'b'],
      ['worker:k2/encode', null],
    ]);
  });

  it("a software job takes the local slot while it is free, and a worker's only when it is busy", async () => {
    for (const [i, id] of ['a', 'b'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'software');
    executor.ready('b', 'encode', 'software');
    await flush();
    expect(executor.exec('a').slot).toBe(NVIDIA_SLOT);
    expect(executor.exec('b').slot).toBe(REMOTE_CPU_SLOT);
  });

  it('a job no worker can run waits for this server; the job behind it takes the worker', async () => {
    for (const [i, id] of ['x', 'a', 'b'].entries()) job(id, { queuedAt: i });
    executor.refuses.add('a@worker:k1/encode');
    executor.refuses.add('a@worker:k2/encode');
    scheduler.start();
    await flush();
    executor.ready('x', 'encode', 'gpu');
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush(); // a fits no free slot it can run on: b is prepared
    executor.ready('b', 'encode', 'gpu');
    await flush();
    expect(executor.executeOrder).toEqual(['x', 'b']);
    expect(executor.exec('b').slot).toBe(REMOTE_SLOT);
    executor.finish('x');
    await flush();
    expect(executor.exec('a').slot).toBe(NVIDIA_SLOT);
  });

  it("a job that failed on the worker's GPU skips it; one that failed here goes to the worker", async () => {
    for (const [i, id] of ['x', 'a', 'b'].entries()) job(id, { queuedAt: i });
    updateJob(db, 'a', { failedGpus: ['k1/nvidia:0'] }, now());
    updateJob(db, 'b', { failedGpus: ['nvidia:0'] }, now());
    executor.refuses.add('a@worker:k2/encode');
    executor.refuses.add('b@worker:k2/encode');
    scheduler.start();
    await flush();
    executor.ready('x', 'encode', 'gpu');
    await flush();
    executor.ready('a', 'encode', 'gpu');
    executor.ready('b', 'encode', 'gpu');
    await flush();
    expect(executor.executeOrder).toEqual(['x', 'b']);
    expect(executor.exec('b').slot).toBe(REMOTE_SLOT);
    executor.finish('x');
    await flush();
    expect(executor.exec('a').slot).toBe(NVIDIA_SLOT);
  });

  it('a job that failed here, with only a worker it cannot run on left, still runs here', async () => {
    job('a', { queuedAt: 1 });
    updateJob(db, 'a', { failedGpus: ['nvidia:0'] }, now());
    executor.refuses.add('a@worker:k1/encode');
    executor.refuses.add('a@worker:k2/encode');
    scheduler.start();
    await flush();
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').slot).toBe(NVIDIA_SLOT);
  });

  it('a worker going offline keeps its running job in the status, and its paused job waits for it', async () => {
    for (const [i, id] of ['x', 'a', 'c'].entries()) job(id, { queuedAt: i });
    scheduler.start();
    await flush();
    executor.ready('x', 'encode', 'gpu');
    executor.ready('a', 'encode', 'gpu');
    await flush();
    expect(executor.exec('a').slot).toBe(REMOTE_SLOT);
    scheduler.pauseJob('a');
    await flush();
    slots = [NVIDIA_SLOT]; // the worker went offline
    executor.finish('x');
    scheduler.resumeJob('a');
    await flush();
    // Its ffmpeg runs on the worker: it never takes this server's free slot.
    expect(executor.exec('a').proc.signals).toEqual(['SIGSTOP']);
    executor.ready('c', 'encode', 'gpu');
    await flush();
    expect(executor.exec('c').slot).toBe(NVIDIA_SLOT);
    slots = [NVIDIA_SLOT, REMOTE_SLOT]; // back online
    scheduler.tick();
    await flush();
    expect(executor.exec('a').proc.signals).toEqual(['SIGSTOP', 'SIGCONT']);
    expect(holders()).toEqual([
      ['gpu:0', 'c'],
      ['worker:k1/encode', 'a'],
    ]);
  });
});

describe('pickSlot', () => {
  const NULL_SLOT: EncodeSlot = { id: 'encode', label: 'Encode', device: null, gpuId: null };
  const both = [NVIDIA_SLOT, INTEL_SLOT];
  const cases: [string, SlotFit, EncodeSlot[], EncodeSlot[], EncodeSlot | undefined][] = [
    ['gpu: the first free slot', 'gpu', both, both, NVIDIA_SLOT],
    ['software: the last free slot', 'software', both, both, INTEL_SLOT],
    ['nvidia: only an NVIDIA slot', 'nvidia', [INTEL_SLOT], both, undefined],
    ['intel: the first Intel slot', 'intel', both, both, INTEL_SLOT],
    [
      'nvidia with no NVIDIA slot at all: the first free one',
      'nvidia',
      [INTEL_SLOT],
      [INTEL_SLOT],
      INTEL_SLOT,
    ],
    ['a slot with no device fits intel', 'intel', [NULL_SLOT], [NULL_SLOT], NULL_SLOT],
    [
      'a slot with no device fits nvidia',
      'nvidia',
      [INTEL_SLOT, NULL_SLOT],
      [INTEL_SLOT, NULL_SLOT],
      NULL_SLOT,
    ],
    ['nothing free: none', 'gpu', [], both, undefined],
    [
      'software: the last free local slot before any remote one',
      'software',
      [NVIDIA_SLOT, INTEL_SLOT, REMOTE_SLOT],
      [NVIDIA_SLOT, INTEL_SLOT, REMOTE_SLOT],
      INTEL_SLOT,
    ],
    [
      'software with no local slot free: the last remote one',
      'software',
      [REMOTE_SLOT, REMOTE_CPU_SLOT],
      [NVIDIA_SLOT, REMOTE_SLOT, REMOTE_CPU_SLOT],
      REMOTE_CPU_SLOT,
    ],
  ];
  it.each(cases)('%s', (_name, fit, free, all, want) => {
    expect(pickSlot(free, all, fit)).toBe(want);
  });

  it('skips the GPUs a job failed on', () => {
    expect(pickSlot(both, both, 'gpu', ['nvidia:0'])).toBe(INTEL_SLOT);
    expect(pickSlot([NVIDIA_SLOT], both, 'gpu', ['nvidia:0'])).toBeUndefined();
    // Its vendor's only GPU failed: no slot (it never moves to the other vendor).
    expect(pickSlot(both, both, 'nvidia', ['nvidia:0'])).toBeUndefined();
    expect(pickSlot(both, both, 'intel', ['intel:0000:07:00.0'])).toBeUndefined();
  });
});
