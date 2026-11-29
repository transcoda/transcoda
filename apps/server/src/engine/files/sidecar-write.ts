// Subtitle files written next to the video (Extract subtitles to files): staged as tmp files
// beside their destination before the write, installed without clobbering after it.
import { basename, dirname, join } from 'node:path';
import { errorCode, type FsOps, renameNoClobber, syncDirs, why } from '../../platform/fs-ops.ts';
import type { Logger } from '../../platform/logger.ts';

/** One file to write: where ffmpeg extracted it, its name, and what to do with one already there. */
export interface SidecarToWrite {
  from: string;
  file: string;
  ifExists: 'keep' | 'replace';
}

/** A file copied beside its destination as `.transcoda-<job>.sub-<n>.tmp`, not yet in place. */
export interface StagedSidecar {
  tmp: string;
  dest: string;
  ifExists: 'keep' | 'replace';
}

/**
 * The tmp of the n-th file. It matches the startup sweep's stray-tmp pattern, so a tmp a crash
 * left behind is removed on the next start.
 */
export function sidecarTmpPath(dir: string, jobId: string, n: number): string {
  return join(dir, `.transcoda-${jobId}.sub-${n + 1}.tmp`);
}

/**
 * Copies each file to a tmp in `dir` (owned like the result when `owner` is set; a refused chown
 * is ignored, as for the result). On any failure the tmps staged so far are removed and the error
 * is thrown: nothing is left in the library.
 */
export async function stageSidecars(
  fs: FsOps,
  input: {
    jobId: string;
    dir: string;
    files: readonly SidecarToWrite[];
    owner: { uid: number; gid: number } | null;
  },
): Promise<StagedSidecar[]> {
  const staged: StagedSidecar[] = [];
  try {
    for (const [n, f] of input.files.entries()) {
      const tmp = sidecarTmpPath(input.dir, input.jobId, n);
      staged.push({ tmp, dest: join(input.dir, f.file), ifExists: f.ifExists });
      await fs.copyFile(f.from, tmp);
      if (input.owner !== null) {
        try {
          await fs.chown(tmp, input.owner.uid, input.owner.gid);
        } catch (err) {
          if (errorCode(err) !== 'EPERM') throw err;
        }
      }
    }
  } catch (err) {
    await dropStaged(fs, staged);
    throw err;
  }
  return staged;
}

/** Removes staged tmps that are still there; never throws (the startup sweep removes the rest). */
export async function dropStaged(fs: FsOps, staged: readonly StagedSidecar[]): Promise<void> {
  for (const s of staged) {
    try {
      await fs.unlink(s.tmp);
    } catch {
      // Gone already, or left for the sweep.
    }
  }
}

export interface InstallResult {
  /** File names now in place. */
  written: string[];
  /** Why a file was not written: one already there was kept. Not a problem. */
  notes: string[];
  /** What went wrong; the file it names was not written. */
  problems: string[];
}

/**
 * Puts each staged file at its destination with a no-clobber rename. A destination already taken
 * keeps its file when the plan says `keep` or `recycle` is null (a move or copy never replaces a
 * file); with `replace` the old file goes through `recycle` first, and stays when that fails. The
 * tmp of a file not installed is removed. Never throws.
 */
export async function installSidecars(
  fs: FsOps,
  staged: readonly StagedSidecar[],
  deps: { recycle: ((path: string) => Promise<string | null>) | null; log: Logger },
): Promise<InstallResult> {
  const out: InstallResult = { written: [], notes: [], problems: [] };
  for (const s of staged) {
    const name = basename(s.dest);
    try {
      if (await fs.exists(s.dest)) {
        if (s.ifExists === 'keep' || deps.recycle === null) {
          out.notes.push(`subtitle file ${name} was already there and was kept`);
          await dropStaged(fs, [s]);
          continue;
        }
        const problem = await deps.recycle(s.dest);
        if (problem !== null) {
          out.problems.push(`${problem}; the new ${name} was not written`);
          await dropStaged(fs, [s]);
          continue;
        }
      }
      await renameNoClobber(fs, s.tmp, s.dest);
      out.written.push(name);
    } catch (err) {
      out.problems.push(`subtitle file ${name} could not be written: ${why(err)}`);
      await dropStaged(fs, [s]);
    }
  }
  const dirs = [...new Set(staged.map((s) => dirname(s.dest)))];
  if (out.written.length > 0) {
    try {
      await syncDirs(fs, dirs, deps.log);
    } catch (err) {
      out.problems.push(`the folder of the subtitle files could not be synced: ${why(err)}`);
    }
  }
  return out;
}
