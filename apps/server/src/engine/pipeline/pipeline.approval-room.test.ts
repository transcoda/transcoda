// The room for results waiting for approval (TRANSCODA_APPROVAL_MAX_GB): a job whose result would
// not fit waits in the queue, held, before encoding when its size can be told and after encoding
// when it cannot, and runs again on its own once a parked result is answered. The original is
// never touched while it waits, and the jobs behind it run meanwhile. The first job held keeps the
// room it waits for from the jobs behind it, and a new version of its workflow lets it go.
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { asSession, login, send } from '../../app/testing/http.ts';
import { findApproval } from '../../db/repos/jobs/jobs.ts';
import { edge, mainGraph, node } from '../../workflows/testing.ts';
import {
  ALICE,
  file,
  line,
  listAll,
  queue,
  replaceNode,
  root,
  row,
  settled,
  setup,
  spawner,
  t,
  toH264,
  transcodeDir,
  until,
  workflow,
} from './testing.ts';

const approval = () => node('ap', 'core:approval', { expireAfterDays: 7 });
const withApproval = () =>
  workflow(line(node('in', 'core:input-manual'), toH264(), approval(), replaceNode()));

/** A second file in the library, of `bytes`. */
async function another(name: string, bytes: number): Promise<string> {
  const path = join(root, 'Show', name);
  await writeFile(path, Buffer.alloc(bytes, 3));
  return path;
}

/** Starts the engine, encodes the first file to 600 bytes and waits until it is parked. */
async function parkFirst(wf: string): Promise<string> {
  const id = await queue(file(), wf);
  await t.deps.engine.start();
  await until('spawn', () => spawner.calls.length >= 1);
  await spawner.complete({ bytes: 600 });
  await until('parked', () => findApproval(t.db, id) !== null);
  return id;
}

describe('pipeline: room for results waiting for approval', () => {
  it('holds a job before encoding when its result would not fit, runs the others, and runs it once room frees up', async () => {
    await t.deps.engine.stop();
    // 1500 B: the first result (600) leaves 900, less than the next file's 1000.
    await setup({ approvalMaxBytes: 1500 });
    const wf = withApproval();
    const first = await parkFirst(wf);

    const second = await queue(await another('b.mkv', 1000), wf);
    await until('held', () => row(second).approvalRoomBytes !== null);
    expect(row(second)).toMatchObject({ state: 'queued', approvalRoomBytes: 1000 });
    expect(row(second).reason).toBe(
      'waiting for room for approval: the result needs about 1.00 kB, 900 B of 1.50 kB free; it runs again once results waiting for approval are answered',
    );
    // Not encoded: nothing was spent on a result that could not wait.
    expect(spawner.calls).toHaveLength(1);

    // A job without an Approval step is not held up behind it.
    const plain = workflow(line(node('in', 'core:input-manual'), toH264(), replaceNode()));
    const other = await queue(await another('c.mkv', 1000), plain);
    await until('spawn c', () => spawner.calls.length >= 2);
    await spawner.complete({ bytes: 600 });
    expect((await settled(other)).state).toBe('done');
    expect(row(second).approvalRoomBytes).toBe(1000);

    // The first result is approved: its room goes to the held job, which runs on its own.
    expect(t.deps.engine.approve(first, ALICE)).toBe('ok');
    expect((await settled(first)).state).toBe('done');
    await until('spawn b', () => spawner.calls.length >= 3);
    expect(row(second).approvalRoomBytes).toBeNull();
    await spawner.complete({ bytes: 600 });
    await until('b parked', () => findApproval(t.db, second) !== null);
    expect(row(second)).toMatchObject({ state: 'verifying', reason: 'waiting for approval' });
  });

  it('a result larger than the room left is discarded after encoding; the job waits, held, and parks after a Reject', async () => {
    await t.deps.engine.stop();
    await setup({ approvalMaxBytes: 1500 });
    const wf = withApproval();
    const first = await parkFirst(wf);

    // 500 B expects a result of about 500 (900 free): it is encoded, and comes out at 1000.
    const small = await another('b.mkv', 500);
    const second = await queue(small, wf);
    await until('spawn b', () => spawner.calls.length >= 2);
    await spawner.complete({ bytes: 1000 });
    await until('held', () => row(second).approvalRoomBytes !== null);
    expect(row(second)).toMatchObject({ state: 'queued', approvalRoomBytes: 1000, lane: null });
    expect(row(second).reason).toMatch(
      /^waiting for room for approval: the result took 1\.00 kB and was discarded, 900 B of 1\.50 kB free;/,
    );
    expect(findApproval(t.db, second)).toBeNull();
    // Its temp dir went with the result; the original is untouched.
    expect((await listAll(transcodeDir)).some((p) => p.includes(second))).toBe(false);
    expect((await stat(small)).size).toBe(500);

    expect(t.deps.engine.reject(first, ALICE)).toBe('ok');
    expect((await settled(first)).state).toBe('kept_original');
    await until('spawn b again', () => spawner.calls.length >= 3);
    await spawner.complete({ bytes: 1000 });
    await until('b parked', () => findApproval(t.db, second) !== null);
    expect(findApproval(t.db, second)).toMatchObject({ afterBytes: 1000 });
  });

  it('a size gate before the Approval bounds the result: a job it lets fit is not held', async () => {
    await t.deps.engine.stop();
    await setup({ approvalMaxBytes: 1500 });
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        toH264(),
        node('sg', 'core:size-gate', { minSavingPercent: 20 }),
        approval(),
        replaceNode(),
      ],
      [
        edge('in', 'ev'),
        edge('ev', 'sg'),
        edge('sg', 'ap', { from: 'pass' }),
        edge('ap', 'ro', { from: 'pass' }),
      ],
    );
    const wf = workflow(graph);
    const first = await parkFirst(wf);
    expect(first).toBeTruthy();
    // 1000 B through a 20% gate parks at most 800, which fits the 900 left: encoded.
    const second = await queue(await another('b.mkv', 1000), wf);
    await until('spawn b', () => spawner.calls.length >= 2);
    expect(row(second).approvalRoomBytes).toBeNull();
  });

  it('a result larger than the whole limit is never held: the job fails and the original stays', async () => {
    await t.deps.engine.stop();
    await setup({ approvalMaxBytes: 599 });
    const id = await queue(file(), withApproval());
    await t.deps.engine.start();
    await until('spawn', () => spawner.calls.length >= 1);
    await spawner.complete({ bytes: 600 });
    const job = await settled(id);
    expect(job).toMatchObject({
      state: 'failed',
      failureCode: 'workflow',
      approvalRoomBytes: null,
    });
    expect(job.reason).toBe(
      'approval: the result (600 B) is larger than the 599 B results waiting for approval may take; it was discarded',
    );
    expect((await stat(file())).size).toBe(1000);
  });

  it('a smaller job behind a held one does not take the room it waits for: both run in order once room frees up', async () => {
    await t.deps.engine.stop();
    await setup({ approvalMaxBytes: 1500 });
    const wf = withApproval();
    const first = await parkFirst(wf);
    // 900 free: the 1000 B job is held; the 500 B one behind it would fit, but the room is its.
    const big = await queue(await another('b.mkv', 1000), wf);
    await until('big held', () => row(big).approvalRoomBytes !== null);
    const small = await queue(await another('c.mkv', 500), wf);
    await until('small held', () => row(small).approvalRoomBytes !== null);
    expect(row(small).reason).toBe(
      'waiting for room for approval: the result needs about 500 B, 900 B of 1.50 kB free, kept first for a job ahead of it that needs 1.00 kB; it runs again once results waiting for approval are answered',
    );
    expect(spawner.calls).toHaveLength(1);

    // Approved: 1500 free covers the big one (1000) and then the small one (500).
    expect(t.deps.engine.approve(first, ALICE)).toBe('ok');
    await until('both let go', () => row(big).approvalRoomBytes === null);
    expect(row(small).approvalRoomBytes).toBeNull();
    // One encode lane, either may go first; each result is its source's size and both fit.
    await until('spawn 2', () => spawner.calls.length >= 2);
    await spawner.complete();
    await until('spawn 3', () => spawner.calls.length >= 3);
    await spawner.complete();
    await until('both parked', () => [big, small].every((id) => findApproval(t.db, id) !== null));
  });

  it('a held job is let go when its workflow gets a version without Approval, and runs to the end', async () => {
    await t.deps.engine.stop();
    await setup({ approvalMaxBytes: 1500 });
    const wf = withApproval();
    await parkFirst(wf);
    const second = await queue(await another('b.mkv', 1000), wf);
    await until('held', () => row(second).approvalRoomBytes !== null);
    expect(row(second).workflowVersion).toBe(2);

    // Version 3 writes without asking anyone; activating it lets the held job go at once.
    const plain = line(node('in', 'core:input-manual'), toH264(), replaceNode());
    expect(t.deps.workflows.save({ id: wf, baseVersion: 2, graph: plain }, 'u').version).toBe(3);
    const s = await login(t);
    const res = await send(t, 'POST', `/workflows/${wf}/activate`, {
      body: { version: 3, confirm: true },
      headers: asSession(s, true),
    });
    expect(res.status).toBe(200);
    await until('spawn b', () => spawner.calls.length >= 2);
    expect(row(second)).toMatchObject({ approvalRoomBytes: null, workflowVersion: 3 });
    await spawner.complete({ bytes: 600 });
    expect((await settled(second)).state).toBe('done');
  });
});
