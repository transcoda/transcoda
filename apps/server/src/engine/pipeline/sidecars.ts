// Subtitle files written next to the video (Extract subtitles to files): extracted from the source
// into the temp dir while the Render works, staged beside the destination before a replace and
// put in place after the write; when they are the only change, written next to the original with
// the video left as it is (docs/dev/engine.md, "Subtitle files written next to the video").
import { basename, dirname } from 'node:path';
import { fingerprintKey } from '../../db/repos/files.ts';
import { findJob, type JobRow } from '../../db/repos/jobs/jobs.ts';
import { durableReplaceWrites, fingerprintFromStats } from '../files/replace.ts';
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
import { replaceTarget } from './output.ts';
import {
  type End,
  type Failure,
  fail,
  final,
  message,
  type Prepared,
  retryable,
  Stop,
} from './types.ts';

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
 * original is untouched, so every failure is a problem, never a lost track. `written` counts the
 * files put in place.
 */
export async function writeAfterMoveCopy(
  core: PipelineCore,
  job: JobRow,
  p: Prepared,
  dest: string,
): Promise<{ written: number; problems: string[] }> {
  if (job.dryRun) throw new Error('a subtitle file reached a dry run');
  const files = filesOf(p);
  if (files.length === 0) return { written: 0, problems: [] };
  let staged: StagedSidecar[];
  try {
    staged = await stageSidecars(core.deps.fs, stageInput(core, job, dest, files));
  } catch (err) {
    return {
      written: 0,
      problems: [`the subtitle files could not be copied next to ${dest}: ${message(err)}`],
    };
  }
  const result = await installSidecars(core.deps.fs, staged, {
    recycle: null,
    log: core.deps.log,
  });
  p.warnings.push(...result.notes);
  return { written: result.written.length, problems: result.problems };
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

/** The job's reason when only subtitle files were written: what was written, and the video kept. */
export function sidecarsOnlyNote(written: number, mode: 'kept' | 'moved' | 'copied'): string {
  const files = `${written} subtitle file${written === 1 ? '' : 's'}`;
  if (mode === 'kept') return `wrote ${files} next to the video; the video was kept as it is`;
  return `${mode === 'moved' ? 'moved' : 'copied'} the video as it is, with ${files} next to it`;
}

/** The total size of the extracted files in the temp dir: what an Approval step parks. */
export async function extractedBytes(core: PipelineCore, p: Prepared): Promise<number> {
  let total = 0;
  for (const f of filesOf(p)) total += (await core.deps.fs.stat(f.from)).size;
  return total;
}

/**
 * Replace original when the subtitle files are the only change: the video is not replaced. The
 * files are staged beside the original and put in place as after a replace (a file already there
 * is kept, or with `replace` moved to the Replace step's recycle folder first). The original must
 * still be the file the files were extracted from: a change requeues the job once, as a replace
 * does, then fails it (checked again once the files are staged). Staging that fails writes
 * nothing (retried once), and so does an install that put no file in place and moved none to the
 * recycle folder. Otherwise the job has written: `written` counts the files put in place,
 * `problems` the ones that were not.
 */
export async function writeBesideOriginal(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  actionFolder: string | null,
): Promise<
  | { kind: 'done'; written: number; problems: string[] }
  | { kind: 'requeue'; reason: string; requeues: number }
  | { kind: 'failure'; failure: Failure }
> {
  if (job.dryRun) throw new Error('a subtitle file reached a dry run');
  const { db, fs, log, now } = core.deps;
  const target = await replaceTarget(core, ctl, p, actionFolder);
  if (target.kind === 'failure') return target;
  const same = async (): Promise<boolean> => {
    try {
      const fp = fingerprintFromStats(await fs.stat(p.realPath));
      return fingerprintKey(fp) === fingerprintKey(p.fp);
    } catch {
      return false;
    }
  };
  const changed = () => {
    const fresh = findJob(db, job.id) ?? job;
    const reason = 'file changed during processing';
    if (fresh.requeues < 1) {
      return { kind: 'requeue' as const, reason, requeues: fresh.requeues + 1 };
    }
    return { kind: 'failure' as const, failure: final('source_changed', reason) };
  };
  if (!(await same())) return changed();
  let staged: StagedSidecar[];
  try {
    staged = await stageSidecars(fs, stageInput(core, job, p.realPath, filesOf(p)));
  } catch (err) {
    return {
      kind: 'failure',
      failure: retryable(
        'replace',
        `replace: the subtitle files could not be copied: ${message(err)}`,
      ),
    };
  }
  // Nothing is in place yet: a stop now leaves the library as it was.
  if (ctl.signal.aborted) {
    await dropStaged(fs, staged);
    throw new Stop();
  }
  // The copies took a while: the files still belong to the video next to them.
  if (!(await same())) {
    await dropStaged(fs, staged);
    return changed();
  }
  const recycleTarget = {
    jobId: job.id,
    libraryId: target.libraryId,
    libraryRoot: target.root,
    recycleFolder: target.recycleFolder,
  };
  const record = durableReplaceWrites(db, job.id, now, log).recordRecycled;
  // A file moved to the recycle folder is a change, even when the folder sync after it failed.
  let recycled = 0;
  const recordRecycled: typeof record = (row) => {
    recycled += 1;
    record(row);
  };
  const result = await installSidecars(fs, staged, {
    recycle: (path) => recycleFile(recycleTarget, { fs, recordRecycled, now, log }, path),
    log,
  });
  p.warnings.push(...result.notes);
  // Nothing changed beside the video and something went wrong: the job wrote nothing, so it is
  // not done (a later run would take the file as processed). Retried once.
  if (result.written.length === 0 && recycled === 0 && result.problems.length > 0) {
    return {
      kind: 'failure',
      failure: retryable('replace', `replace: ${result.problems.join('; ')}`),
    };
  }
  return { kind: 'done', written: result.written.length, problems: result.problems };
}
