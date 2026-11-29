import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FsOps, nodeFsOps } from '../../platform/fs-ops.ts';
import type { Logger } from '../../platform/logger.ts';
import { tempDir } from '../testing/fixtures.ts';
import {
  dropStaged,
  installSidecars,
  type SidecarToWrite,
  sidecarTmpPath,
  stageSidecars,
} from './sidecar-write.ts';

let base: string;
let dir: string;
let temp: string;
const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(async () => {
  base = await realpath(await tempDir('sidecar-write-'));
  dir = join(base, 'Show');
  temp = join(base, 'temp');
  await mkdir(dir, { recursive: true });
  await mkdir(temp, { recursive: true });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** Files extracted into the temp dir, ready to stage. */
async function extracted(
  files: { file: string; text: string; ifExists?: 'keep' | 'replace' }[],
): Promise<SidecarToWrite[]> {
  return Promise.all(
    files.map(async (f, n) => {
      const from = join(temp, `extract-${n + 1}.srt`);
      await writeFile(from, f.text);
      return { from, file: f.file, ifExists: f.ifExists ?? 'keep' };
    }),
  );
}

const stage = (files: SidecarToWrite[], fs: FsOps = nodeFsOps) =>
  stageSidecars(fs, { jobId: 'job1', dir, files, owner: null });

describe('stageSidecars and installSidecars', () => {
  it('stages tmps the startup sweep would take for strays, then puts each file in place', async () => {
    const files = await extracted([
      { file: 'Show.en.srt', text: 'one' },
      { file: 'Show.de.forced.srt', text: 'two' },
    ]);
    const staged = await stage(files);
    expect(staged.map((s) => s.tmp)).toEqual([
      join(dir, '.transcoda-job1.sub-1.tmp'),
      join(dir, '.transcoda-job1.sub-2.tmp'),
    ]);
    expect(sidecarTmpPath(dir, 'job1', 0)).toMatch(/\/\.transcoda-.+\.tmp$/);
    // Nothing is in place before the install.
    expect((await readdir(dir)).sort()).toEqual([
      '.transcoda-job1.sub-1.tmp',
      '.transcoda-job1.sub-2.tmp',
    ]);
    const result = await installSidecars(nodeFsOps, staged, { recycle: null, log });
    expect(result).toEqual({
      written: ['Show.en.srt', 'Show.de.forced.srt'],
      notes: [],
      problems: [],
    });
    expect((await readdir(dir)).sort()).toEqual(['Show.de.forced.srt', 'Show.en.srt']);
    expect(await readFile(join(dir, 'Show.en.srt'), 'utf8')).toBe('one');
  });

  it('a failed copy removes what it staged and throws', async () => {
    const files = await extracted([
      { file: 'Show.en.srt', text: 'one' },
      { file: 'Show.de.srt', text: 'two' },
    ]);
    let calls = 0;
    const failing: FsOps = {
      ...nodeFsOps,
      copyFile: async (a, b) => {
        calls += 1;
        if (calls === 2) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        return nodeFsOps.copyFile(a, b);
      },
    };
    await expect(stage(files, failing)).rejects.toThrow('no space left');
    expect(await readdir(dir)).toEqual([]);
  });

  it('keeps a file already there (keep, or no recycling) and removes its tmp', async () => {
    await writeFile(join(dir, 'Show.en.srt'), 'old');
    const staged = await stage(
      await extracted([{ file: 'Show.en.srt', text: 'new', ifExists: 'replace' }]),
    );
    const result = await installSidecars(nodeFsOps, staged, { recycle: null, log });
    expect(result).toEqual({
      written: [],
      notes: ['subtitle file Show.en.srt was already there and was kept'],
      problems: [],
    });
    expect(await readdir(dir)).toEqual(['Show.en.srt']);
    expect(await readFile(join(dir, 'Show.en.srt'), 'utf8')).toBe('old');
  });

  it('replaces a file already there after recycling it; a failed recycle keeps it', async () => {
    await writeFile(join(dir, 'Show.en.srt'), 'old');
    const recycled: string[] = [];
    const staged = await stage(
      await extracted([{ file: 'Show.en.srt', text: 'new', ifExists: 'replace' }]),
    );
    const result = await installSidecars(nodeFsOps, staged, {
      recycle: async (path) => {
        recycled.push(await readFile(path, 'utf8'));
        await rm(path);
        return null;
      },
      log,
    });
    expect(result.written).toEqual(['Show.en.srt']);
    expect(recycled).toEqual(['old']);
    expect(await readFile(join(dir, 'Show.en.srt'), 'utf8')).toBe('new');

    const again = await stage(
      await extracted([{ file: 'Show.en.srt', text: 'newer', ifExists: 'replace' }]),
    );
    const refused = await installSidecars(nodeFsOps, again, {
      recycle: async () => 'subtitle file Show.en.srt could not be recycled: EACCES',
      log,
    });
    expect(refused.problems).toEqual([
      'subtitle file Show.en.srt could not be recycled: EACCES; the new Show.en.srt was not written',
    ]);
    expect(await readdir(dir)).toEqual(['Show.en.srt']);
    expect(await readFile(join(dir, 'Show.en.srt'), 'utf8')).toBe('new');
  });

  it('a file that appears between the check and the rename is never overwritten', async () => {
    const staged = await stage(await extracted([{ file: 'Show.en.srt', text: 'new' }]));
    const racing: FsOps = {
      ...nodeFsOps,
      exists: async (p) => {
        const there = await nodeFsOps.exists(p);
        if (p === join(dir, 'Show.en.srt')) await writeFile(p, 'theirs');
        return there;
      },
    };
    const result = await installSidecars(racing, staged, { recycle: null, log });
    expect(result.written).toEqual([]);
    expect(result.problems[0]).toMatch(/^subtitle file Show.en.srt could not be written: /);
    expect(await readFile(join(dir, 'Show.en.srt'), 'utf8')).toBe('theirs');
    expect(await readdir(dir)).toEqual(['Show.en.srt']);
  });

  it('dropStaged removes the tmps and never throws', async () => {
    const staged = await stage(await extracted([{ file: 'Show.en.srt', text: 'x' }]));
    await dropStaged(nodeFsOps, staged);
    await dropStaged(nodeFsOps, staged);
    expect(await readdir(dir)).toEqual([]);
  });
});
