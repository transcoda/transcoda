// After a replace: the subtitle files that were embedded move to the recycle folder.
import { basename, dirname } from 'node:path';
import type { BuildModel } from '@transcoda/sdk';
import type { RecycledInsert } from '../../db/repos/recycled.ts';
import { type FsOps, renameNoClobber, syncDirs, why } from '../../platform/fs-ops.ts';
import type { Logger } from '../../platform/logger.ts';
import { extraInputOf, isExtraStream } from '../model/model.ts';
import { isWithin } from './paths.ts';
import { recyclePathFor } from './replace.ts';

/** Where a recycled subtitle file goes and how it is recorded. */
export interface RecycleTarget {
  jobId: string;
  libraryId: string;
  libraryRoot: string;
  recycleFolder: string;
}
export interface RecycleDeps {
  fs: FsOps;
  recordRecycled(row: RecycledInsert): void;
  now(): Date;
  log: Logger;
}

/**
 * Moves each extra input with `afterReplace: 'recycle'` whose stream was kept (so it is in the
 * replaced file) to the recycle folder with {@link recycleFile}. A file planned but dropped (the
 * container could not hold it) stays. Never deletes a file; a failure is a problem string
 * (`subtitle file Show.de.srt could not be recycled: <why>`), never a throw.
 */
export async function recycleSidecars(
  input: RecycleTarget & { model: BuildModel },
  deps: RecycleDeps,
): Promise<string[]> {
  const { model } = input;
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const s of model.streams) {
    if (!isExtraStream(s) || !s.keep) continue;
    const extra = extraInputOf(model, s);
    if (extra === null || extra.afterReplace !== 'recycle' || seen.has(extra.path)) continue;
    seen.add(extra.path);
    const problem = await recycleFile(input, deps, extra.path);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}

/**
 * Moves one subtitle file in the library to `recyclePathFor(recycleFolder, libraryRoot, path, n)`
 * with the first free `n`, without clobbering, and records it like a recycled original. Returns a
 * problem string (null when it was moved), never throws: when the move failed the file is where
 * it was.
 *
 * The move is `renameNoClobber`: where hard links work it links the file into the recycle folder,
 * then unlinks the old name. If that unlink fails, the file is left under both names (one inode,
 * a stray hard link beside the video) and the problem is reported; the recycled copy is not
 * recorded then, and nothing removes the stray name automatically.
 */
export async function recycleFile(
  input: RecycleTarget,
  deps: RecycleDeps,
  path: string,
): Promise<string | null> {
  const { fs, log } = deps;
  try {
    // Only a realpath inside the library: a parent directory swapped for a symlink since the
    // build would move a file from elsewhere (lstat only checks the last component).
    if (
      path === input.libraryRoot ||
      !isWithin(path, input.libraryRoot) ||
      (await fs.realpath(path)) !== path
    ) {
      throw new Error('its path is not a real path in the library');
    }
    const st = await fs.lstat(path);
    if (!st.isFile()) throw new Error('it is no longer a regular file');
    let n = 0;
    let dest = recyclePathFor(input.recycleFolder, input.libraryRoot, path);
    while (await fs.exists(dest)) {
      n += 1;
      dest = recyclePathFor(input.recycleFolder, input.libraryRoot, path, n);
    }
    await fs.mkdir(dirname(dest));
    await renameNoClobber(fs, path, dest);
    // Recorded as soon as it is there, so retention prunes it even if the sync below fails.
    deps.recordRecycled({
      path: dest,
      libraryId: input.libraryId,
      jobId: input.jobId,
      sizeBytes: st.size,
      recycledAt: deps.now().toISOString(),
      kind: 'sidecar',
      originalPath: path,
    });
    try {
      await syncDirs(fs, [dirname(dest), dirname(path)], log);
    } catch (err) {
      return `subtitle file ${basename(path)} was moved to the recycle folder but the folder sync failed: ${why(err)}`;
    }
    return null;
  } catch (err) {
    log.warn({
      msg: 'could not recycle a subtitle file',
      job: input.jobId,
      file: basename(path),
    });
    return `subtitle file ${basename(path)} could not be recycled: ${why(err)}`;
  }
}
