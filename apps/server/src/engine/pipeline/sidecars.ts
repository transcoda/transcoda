// Subtitle files written next to the video (Extract subtitles to files): extracted from the source
// into the temp dir while the Render works, staged beside the destination before a replace and
// put in place after the write (docs/dev/engine.md, "Subtitle files written next to the video").
import { basename, dirname } from 'node:path';
import type { JobRow } from '../../db/repos/jobs/jobs.ts';
import { durableReplaceWrites } from '../files/replace.ts';
import { recycleFile } from '../files/sidecar-recycle.ts';
import {
  dropStaged,
  installSidecars,
  type SidecarToWrite,
  type StagedSidecar,
  stageSidecars,
} from '../files/sidecar-write.ts';
import { isPlainFileName, sidecarExtractArgs, sidecarTempPath } from '../model/model.ts';
import type { JobControl } from '../queue/scheduler.ts';
import type { PipelineCore } from './core.ts';
import { coverTimeoutMs } from './encode.ts';
import { type End, fail, final, message, type Prepared, retryable } from './types.ts';

/** The files the model writes, with where each was extracted to. */
function filesOf(p: Prepared): SidecarToWrite[] {
  return (p.model.sidecarOutputs ?? []).map((out, n) => ({
    from: sidecarTempPath(p.tempDir, n, out),
    file: out.file,
    ifExists: out.ifExists,
  }));
}

/**
 * Extracts every subtitle file of the model from the source into the temp dir, in one ffmpeg run
 * (the source is read once). Null when done or there is nothing to extract; else how the job ends:
 * a file name with a folder in it is final, an ffmpeg failure is retried once.
 */
export async function extractSidecars(
  core: PipelineCore,
  ctl: JobControl,
  p: Prepared,
): Promise<End | null> {
  const outputs = p.model.sidecarOutputs ?? [];
  if (outputs.length === 0) return null;
  const bad = outputs.find((o) => !isPlainFileName(o.file));
  if (bad !== undefined) {
    return fail(
      final('encode', `render: ${bad.file} is not a file name a subtitle can be written to`),
    );
  }
  const paths = outputs.map((out, n) => sidecarTempPath(p.tempDir, n, out));
  const timeout = coverTimeoutMs(p.probe.sizeBytes);
  try {
    await core.exec(
      core.deps.config.ffmpegPath,
      sidecarExtractArgs(p.realPath, outputs, paths),
      ctl.signal,
      timeout,
    );
  } catch (err) {
    core.stopIfAborted(ctl);
    return fail(retryable('encode', `render: ${extractFailure(err, timeout)}`));
  }
  core.stopIfAborted(ctl);
  for (const [n, path] of paths.entries()) {
    if (!(await core.deps.fs.exists(path))) {
      return fail(
        final('encode', `render: ffmpeg wrote no file for ${outputs[n]?.file ?? basename(path)}`),
      );
    }
  }
  return null;
}

/** Why the extraction failed, in one line: a timeout in words, else ffmpeg's last error line. */
function extractFailure(err: unknown, timeoutMs: number): string {
  const e = (typeof err === 'object' && err !== null ? err : {}) as {
    killed?: unknown;
    stderr?: unknown;
  };
  if (e.killed === true) {
    const minutes = Math.round(timeoutMs / 60_000);
    return `extracting the subtitle files took longer than ${minutes} min and was stopped`;
  }
  const lines = typeof e.stderr === 'string' ? e.stderr.trim().split('\n') : [];
  const last = lines.at(-1)?.trim();
  return `could not extract the subtitle files: ${last || message(err)}`;
}

/**
 * Before a replace: the files are copied as tmps beside the original, so a copy that fails (a
 * full disk) fails the job before anything is written, and a track the plan takes out of the file
 * is never lost. Returns the staged files, or how the job ends (retried once; nothing written).
 */
export async function stageBeforeReplace(
  core: PipelineCore,
  job: JobRow,
  p: Prepared,
): Promise<{ staged: StagedSidecar[] } | { end: End }> {
  if (job.dryRun) throw new Error('a subtitle file reached a dry run');
  const files = filesOf(p);
  if (files.length === 0) return { staged: [] };
  try {
    return { staged: await stageSidecars(core.deps.fs, stageInput(core, job, p.realPath, files)) };
  } catch (err) {
    return {
      end: fail(
        retryable('replace', `replace: the subtitle files could not be copied: ${message(err)}`),
      ),
    };
  }
}

/** A failed or refused replace: its staged files go; the original is as it was. */
export async function dropBeforeReplace(core: PipelineCore, staged: StagedSidecar[]) {
  await dropStaged(core.deps.fs, staged);
}

/**
 * After a replace: each staged file is put in place next to the replaced file. A file already
 * there is kept, or with `replace` moved to the recycle folder of the replace first. Returns the
 * problems (a file not written; its track is still in the recycled original); notes about kept
 * files become warnings.
 */
export async function installAfterReplace(
  core: PipelineCore,
  job: JobRow,
  p: Prepared,
  staged: StagedSidecar[],
  r: { recycleFolder: string; libraryRoot: string },
): Promise<string[]> {
  if (staged.length === 0) return [];
  const { db, fs, log, now } = core.deps;
  const target = {
    jobId: job.id,
    libraryId: p.library.id,
    libraryRoot: r.libraryRoot,
    recycleFolder: r.recycleFolder,
  };
  const recordRecycled = durableReplaceWrites(db, job.id, now, log).recordRecycled;
  const result = await installSidecars(fs, staged, {
    recycle: (path) => recycleFile(target, { fs, recordRecycled, now, log }, path),
    log,
  });
  p.warnings.push(...result.notes);
  return result.problems;
}

/**
 * After a move or copy: the files are written next to the destination (staged, then put in
 * place). A file already there is always kept: a move or copy never writes over a file. The
 * original is untouched, so every failure is a problem, never a lost track.
 */
export async function writeAfterMoveCopy(
  core: PipelineCore,
  job: JobRow,
  p: Prepared,
  dest: string,
): Promise<string[]> {
  if (job.dryRun) throw new Error('a subtitle file reached a dry run');
  const files = filesOf(p);
  if (files.length === 0) return [];
  let staged: StagedSidecar[];
  try {
    staged = await stageSidecars(core.deps.fs, stageInput(core, job, dest, files));
  } catch (err) {
    return [`the subtitle files could not be copied next to ${dest}: ${message(err)}`];
  }
  const result = await installSidecars(core.deps.fs, staged, {
    recycle: null,
    log: core.deps.log,
  });
  p.warnings.push(...result.notes);
  return result.problems;
}

function stageInput(core: PipelineCore, job: JobRow, video: string, files: SidecarToWrite[]) {
  const { config } = core.deps;
  return {
    jobId: job.id,
    dir: dirname(video),
    files,
    owner:
      config.puid !== null && config.pgid !== null ? { uid: config.puid, gid: config.pgid } : null,
  };
}
