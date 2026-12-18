// Extract subtitles to files through the pipeline with fakes: extraction failures, a copy that
// fails before the replace, a replace that does not happen, and what is left in the library;
// when the files are the only change, the video is left alone.
import { readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonValue } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../../app/testing/app.ts';
import {
  findApproval,
  findApprovalResume,
  findJobResult,
  listTrace,
  parkedBytes,
  setApprovalResume,
} from '../../db/repos/jobs/jobs.ts';
import { node } from '../../workflows/testing.ts';
import { probeOf } from '../testing/builders.ts';
import {
  ALICE,
  base,
  caps,
  configDir,
  execCalls,
  fake,
  fakeExec,
  faultOnce,
  file,
  fsOps,
  line,
  moveCopy,
  queue,
  replaceNode,
  root,
  row,
  settled,
  setup,
  spawner,
  states,
  t,
  toH264,
  transcodeDir,
  until,
  workflow,
} from './testing.ts';

const show = () => join(root, 'Show');
const extract = (settings: Record<string, unknown> = {}) =>
  workflow(
    line(
      node('in', 'core:input-manual'),
      toH264(),
      node('xs', 'core:extract-subtitles', { removeFromFile: true, ...settings }),
      replaceNode(),
    ),
  );

/** The source gets an English subtitle track; the fake ffmpeg writes each extracted file. */
function withSubtitles(): void {
  fake.sourceProbe = probeOf(
    [
      { type: 'video', codec: 'hevc', default: true },
      { type: 'audio', codec: 'aac', language: 'eng', default: true },
      { type: 'subtitle', codec: 'subrip', language: 'eng' },
    ],
    { sizeBytes: 1000 },
  );
  fake.execHook = async (_file, args) => {
    if (!args.includes('-c:s')) return null;
    for (const a of args) if (/extract-\d+\.srt$/.test(a)) await writeFile(a, '1\nhello\n');
    return { stdout: '', stderr: '' };
  };
}

const extractCalls = () => execCalls.filter((c) => c.includes('-c:s'));

describe('pipeline: subtitle files written next to the video', () => {
  it('extracts from the source once, and writes the file next to the replaced one', async () => {
    withSubtitles();
    const id = await queue(file(), extract());
    await t.deps.engine.start();
    await until('spawn', () => spawner.calls.length >= 1);
    await spawner.complete({ bytes: 600 });
    expect(await settled(id)).toMatchObject({ state: 'done', reason: null });
    expect(extractCalls()).toHaveLength(1);
    expect(extractCalls()[0]).toContain(file());
    expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
    expect(await readFile(join(show(), 'a.en.srt'), 'utf8')).toBe('1\nhello\n');
  });

  it('an extraction that fails is retried once, then fails the job with nothing written', async () => {
    withSubtitles();
    fake.execHook = async (_file, args) => {
      if (!args.includes('-c:s')) return null;
      throw Object.assign(new Error('Command failed'), {
        code: 1,
        stderr: 'Error opening output file\nInvalid argument\n',
      });
    };
    const id = await queue(file(), extract());
    await t.deps.engine.start();
    expect(await settled(id)).toMatchObject({
      state: 'failed',
      failureCode: 'encode',
      attempt: 2,
      reason: 'render: could not extract the subtitle files: Invalid argument',
    });
    expect(spawner.calls).toHaveLength(0);
    expect(await readdir(show())).toEqual(['a.mkv']);
  });

  it('a copy that fails before the replace writes nothing; the retry writes both', async () => {
    withSubtitles();
    const faulty = faultOnce(fsOps, 'copyFile', (_from, to) => to?.includes('.sub-1.tmp') === true);
    await setup({ fs: faulty });
    const id = await queue(file(), extract());
    await t.deps.engine.start();
    await until('first spawn', () => spawner.calls.length === 1);
    await spawner.complete({ bytes: 600 });
    await until('second spawn', () => spawner.calls.length === 2);
    expect(faulty.fired()).toBe(true);
    // Between the attempts: the original as it was, no subtitle file, no tmp.
    expect(await readdir(show())).toEqual(['a.mkv']);
    expect(row(id).attempt).toBe(2);
    await spawner.complete({ bytes: 600 });
    expect(await settled(id)).toMatchObject({ state: 'done', reason: null });
    expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
  });

  it('a replace that does not happen (the file changed) leaves no tmp beside the original', async () => {
    withSubtitles();
    const id = await queue(file(), extract());
    await t.deps.engine.start();
    await until('first spawn', () => spawner.calls.length === 1);
    const when = new Date(Date.now() - 10 * 60_000);
    await utimes(file(), when, when);
    await spawner.complete({ bytes: 600 });
    await until('second spawn', () => spawner.calls.length === 2);
    expect(row(id)).toMatchObject({ requeues: 1 });
    expect(await readdir(show())).toEqual(['a.mkv']);
    await spawner.complete({ bytes: 600 });
    expect(await settled(id)).toMatchObject({ state: 'done' });
    expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
  });

  it('a file already there when the write runs is kept, and the job says so', async () => {
    withSubtitles();
    // The track stays in the file this time.
    fake.outputProbe = probeOf(
      [
        { type: 'video', codec: 'h264', default: true },
        { type: 'audio', codec: 'aac', language: 'eng', default: true },
        { type: 'subtitle', codec: 'subrip', language: 'eng' },
      ],
      { sizeBytes: 600 },
    );
    const id = await queue(file(), extract({ removeFromFile: false }));
    await t.deps.engine.start();
    await until('spawn', () => spawner.calls.length >= 1);
    // Appears after the plan was built.
    await writeFile(join(show(), 'a.en.srt'), 'theirs');
    await spawner.complete({ bytes: 600 });
    const job = await settled(id);
    expect(job.state).toBe('done');
    expect(findJobResult(t.db, id)?.warnings).toContain(
      'subtitle file a.en.srt was already there and was kept',
    );
    expect(await readFile(join(show(), 'a.en.srt'), 'utf8')).toBe('theirs');
    expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
  });

  describe('the files are the only change', () => {
    /** Extract subtitles (the tracks stay in the file), then `finish`: nothing else changes. */
    const only = (...finish: ReturnType<typeof node>[]) =>
      workflow(
        line(
          node('in', 'core:input-manual'),
          node('xs', 'core:extract-subtitles', {}),
          ...(finish.length > 0 ? finish : [replaceNode()]),
        ),
      );

    it('writes the file next to the original and leaves the video alone: no encode, no replace', async () => {
      withSubtitles();
      const original = await readFile(file());
      const id = await queue(file(), only());
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({
        state: 'done',
        reason: 'wrote 1 subtitle file next to the video; the video was kept as it is',
      });
      expect(spawner.calls).toHaveLength(0);
      expect(extractCalls()).toHaveLength(1);
      expect(await readFile(file())).toEqual(original);
      expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
      const result = findJobResult(t.db, id);
      expect(result).toMatchObject({
        replacedTo: null,
        beforeBytes: original.length,
        afterBytes: original.length,
        outputProbe: null,
        plan: { sidecarsOnly: true, rewrite: true },
      });
      // The job read the original: what it leaves at its path is that file (Already processed).
      expect(result?.outputFingerprint).toBe(result?.fingerprint);
      // It never said it was replacing.
      expect(states(id)).not.toContain('replacing');
      expect(listTrace(t.db, id).findLast((e) => e.port === 'done')?.reason).toBe(
        'Render: only subtitle files to write: extracted them, the video is kept as it is \u2192 Done',
      );
    });

    it('a size gate has nothing to measure and goes on to Yes', async () => {
      withSubtitles();
      const id = await queue(
        file(),
        only(node('sg', 'core:size-gate', { minSavingPercent: 50 }), replaceNode()),
      );
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({ state: 'done' });
      const gate = listTrace(t.db, id).filter((e) => e.nodeId === 'sg' && e.phase === 'finish');
      expect([gate.at(-1)?.port, gate.at(-1)?.findings]).toEqual([
        'pass',
        { minSavingPercent: 50, sidecarsOnly: true },
      ]);
      expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
    });

    it('the original changed after the extraction: requeued once, then it fails with nothing written', async () => {
      withSubtitles();
      const extracting = fake.execHook;
      fake.execHook = async (f, args, signal) => {
        const r = await extracting?.(f, args, signal);
        if (args.includes('-c:s')) {
          const when = new Date(Date.now() - (5 + execCalls.length) * 60_000);
          await utimes(file(), when, when);
        }
        return r ?? null;
      };
      const id = await queue(file(), only());
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({
        state: 'failed',
        failureCode: 'source_changed',
        requeues: 1,
      });
      expect(await readdir(show())).toEqual(['a.mkv']);
    });

    it('a copy that fails writes nothing; the retry writes the file', async () => {
      withSubtitles();
      const faulty = faultOnce(
        fsOps,
        'copyFile',
        (_from, to) => to?.includes('.sub-1.tmp') === true,
      );
      await setup({ fs: faulty });
      const id = await queue(file(), only());
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({ state: 'done', attempt: 2 });
      expect(faulty.fired()).toBe(true);
      expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
    });

    it('an install that puts no file in place is not done: the retry writes the file', async () => {
      withSubtitles();
      const faulty = faultOnce(fsOps, 'link', (_from, to) => to?.endsWith('a.en.srt') === true);
      await setup({ fs: faulty });
      const id = await queue(file(), only());
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({ state: 'done', attempt: 2 });
      expect(faulty.fired()).toBe(true);
      expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
    });

    it('a file moved to the recycle folder is a change: a failed sync after it is not retried', async () => {
      withSubtitles();
      await writeFile(join(show(), 'a.en.srt'), 'old');
      const eio = () => Object.assign(new Error('EIO'), { code: 'EIO' });
      const { fsyncDir } = fsOps;
      const faulty = {
        ...fsOps,
        // The recycle folder's copy of Show (never the library's own folder) cannot be synced.
        fsyncDir: async (p: string) => {
          if (p.endsWith('Show') && p !== show()) throw eio();
          return fsyncDir(p);
        },
      };
      await setup({ fs: faulty });
      const id = await queue(
        file(),
        workflow(
          line(
            node('in', 'core:input-manual'),
            node('xs', 'core:extract-subtitles', { ifExists: 'replace' }),
            replaceNode(),
          ),
        ),
      );
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({ state: 'done', attempt: 1 });
      // The new file waits for the old one's move to be durable, so only the move happened.
      expect(findJobResult(t.db, id)?.problems).toEqual([
        'subtitle file a.en.srt was moved to the recycle folder but the folder sync failed: EIO; the new a.en.srt was not written',
      ]);
      expect(await readdir(show())).toEqual(['a.mkv']);
    });

    it('a move copies the original as it is and never takes it out of the library', async () => {
      withSubtitles();
      const original = await readFile(file());
      const id = await queue(file(), only(moveCopy('move')));
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({
        state: 'done',
        reason: 'copied the video as it is, with 1 subtitle file next to it',
      });
      const out = join(base, 'out', 'Show');
      expect((await readdir(out)).sort()).toEqual(['a.en.srt', 'a.mkv']);
      expect(await readFile(join(out, 'a.mkv'))).toEqual(original);
      expect(await readFile(file())).toEqual(original);
      expect(await readdir(show())).toEqual(['a.mkv']);
    });

    it('an Approval parks only the extracted files, across a restart; Approve writes them', async () => {
      withSubtitles();
      const original = await readFile(file());
      const id = await queue(
        file(),
        only(node('ap', 'core:approval', { expireAfterDays: 7 }), replaceNode()),
      );
      await t.deps.engine.start();
      await until('parked', () => findApproval(t.db, id) !== null);
      // The parked result is the subtitle file (8 bytes), never a copy of the video.
      expect(findApproval(t.db, id)).toMatchObject({ beforeBytes: original.length, afterBytes: 8 });
      expect(parkedBytes(t.db)).toBe(8);
      await t.deps.engine.stop();
      const app = createTestApp({
        db: t.db,
        config: { configDir, transcodeDir, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' },
        capabilities: caps,
        fsOps,
        exec: fakeExec,
      });
      try {
        expect((await app.deps.engine.start()).parked).toEqual([id]);
        await until('waiting again', () => app.deps.engine.approvals.has(id));
        expect(app.deps.engine.approve(id, ALICE)).toBe('ok');
        expect(await settled(id)).toMatchObject({
          state: 'done',
          reason: 'wrote 1 subtitle file next to the video; the video was kept as it is',
        });
        expect(findJobResult(t.db, id)).toMatchObject({ afterBytes: original.length });
        expect(await readFile(file())).toEqual(original);
        expect((await readdir(show())).sort()).toEqual(['a.en.srt', 'a.mkv']);
      } finally {
        await app.deps.engine.stop();
      }
    });

    it('a dry run says so in its plan, extracts nothing and writes nothing', async () => {
      withSubtitles();
      const id = await queue(file(), only(), { dryRun: true });
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({ state: 'dry_run' });
      const result = findJobResult(t.db, id);
      expect(result?.plan?.sidecarsOnly).toBe(true);
      expect(result?.estimatedBytes).toBe((await stat(file())).size);
      expect(result?.command).toContain('-c:s copy -f srt');
      expect(extractCalls()).toHaveLength(0);
      expect(await readdir(show())).toEqual(['a.mkv']);
    });

    it('a dry run: the size gate has nothing to measure, an Approval is still undecided', async () => {
      withSubtitles();
      const id = await queue(
        file(),
        only(
          node('sg', 'core:size-gate', { minSavingPercent: 50 }),
          node('ap', 'core:approval', { expireAfterDays: 7 }),
          replaceNode(),
        ),
        { dryRun: true },
      );
      await t.deps.engine.start();
      expect(await settled(id)).toMatchObject({ state: 'dry_run' });
      const last = (nodeId: string) =>
        listTrace(t.db, id)
          .filter((e) => e.nodeId === nodeId && e.phase === 'finish')
          .at(-1);
      expect(last('sg')).toMatchObject({ port: 'pass', findings: { sidecarsOnly: true } });
      expect(last('ap')?.port ?? null).toBeNull();
      expect(last('ap')?.findings).not.toMatchObject({ sidecarsOnly: true });
    });

    it('a result parked before the plan said files alone is an encoded output: it is kept and replaces the original', async () => {
      withSubtitles();
      const id = await queue(
        file(),
        only(node('ap', 'core:approval', { expireAfterDays: 7 }), replaceNode()),
      );
      await t.deps.engine.start();
      await until('parked', () => findApproval(t.db, id) !== null);
      await t.deps.engine.stop();
      // As an older version parked it: no flag in the plan.
      const resume = findApprovalResume(t.db, id) as {
        plan: Record<string, unknown>;
        outputPath: string;
      };
      delete resume.plan.sidecarsOnly;
      setApprovalResume(t.db, id, resume as unknown as JsonValue);
      // It parked its encode (the extracted file waits beside it, as it did): the parked size
      // is the encode's, which the extracted file's size does not match.
      await writeFile(resume.outputPath, 'the encoded video');
      t.db.prepare('UPDATE job_approvals SET after_bytes = ? WHERE job_id = ?').run(17, id);
      const app = createTestApp({
        db: t.db,
        config: { configDir, transcodeDir, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' },
        capabilities: caps,
        fsOps,
        exec: fakeExec,
      });
      try {
        expect((await app.deps.engine.start()).parked).toEqual([id]);
        await until('waiting again', () => app.deps.engine.approvals.has(id));
        expect(app.deps.engine.approve(id, ALICE)).toBe('ok');
        expect(await settled(id)).toMatchObject({ state: 'done' });
        expect(await readFile(file(), 'utf8')).toBe('the encoded video');
      } finally {
        await app.deps.engine.stop();
      }
    });
  });
});
