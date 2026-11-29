// Extract subtitles to files through the pipeline with fakes: extraction failures, a copy that
// fails before the replace, a replace that does not happen, and what is left in the library.
import { readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findJobResult } from '../../db/repos/jobs/jobs.ts';
import { node } from '../../workflows/testing.ts';
import { probeOf } from '../testing/builders.ts';
import {
  execCalls,
  fake,
  faultOnce,
  file,
  fsOps,
  line,
  queue,
  replaceNode,
  root,
  row,
  settled,
  setup,
  spawner,
  t,
  toH264,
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
});
