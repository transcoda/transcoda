import { dirname, join } from 'node:path';
import type { BuildModel, SidecarOutput } from '@transcoda/sdk';
import type { Database } from '../../db/open.ts';
import { findApprovalResume } from '../../db/repos/jobs/jobs.ts';
import { errorCode, type FsOps } from '../../platform/fs-ops.ts';
import { sidecarTempPath } from '../model/model.ts';

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The parked output of `jobId` is there as it was parked: the snapshot names a file in the job's
 * own temp dir, a regular file (no symlink) of `afterBytes`. A job that only writes subtitle files
 * parked those instead (`plan.sidecarsOnly`): each extracted file is there, and together they
 * are `afterBytes`. Else why not.
 */
export async function parkedOutputProblem(
  db: Database,
  fs: FsOps,
  transcodeDir: string,
  jobId: string,
  afterBytes: number,
): Promise<string | null> {
  const resume = findApprovalResume(db, jobId);
  if (resume === null) return 'nothing was kept to pick it up again';
  const output = resume.outputPath;
  const dir = join(transcodeDir, jobId);
  if (typeof output !== 'string' || dirname(output) !== dir) {
    return 'what was kept of it cannot be read';
  }
  const files = parkedSidecars(resume);
  let size = 0;
  for (const path of files === null
    ? [output]
    : files.map((out, n) => sidecarTempPath(dir, n, out))) {
    try {
      const st = await fs.lstat(path);
      if (!st.isFile()) return 'the parked result is not a file';
      size += st.size;
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return 'the parked result is missing';
      return `the parked result cannot be read: ${message(err)}`;
    }
  }
  return size === afterBytes ? null : 'the parked result changed size';
}

/**
 * The subtitle files a job that writes only them parked; null for any other snapshot. Its plan
 * says so (`plan.sidecarsOnly`): a snapshot parked before that flag holds an encoded output.
 */
function parkedSidecars(resume: Record<string, unknown>): SidecarOutput[] | null {
  const { model, plan } = resume as { model?: BuildModel; plan?: { sidecarsOnly?: unknown } };
  if (plan?.sidecarsOnly !== true || !model) return null;
  return Array.isArray(model.sidecarOutputs) ? model.sidecarOutputs : [];
}
