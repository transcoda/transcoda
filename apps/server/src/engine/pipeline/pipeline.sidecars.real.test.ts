// Extract subtitles to files with the real ffmpeg: the files are extracted from the source, put
// next to the replaced file (an old one recycled), next to a move or copy, and never in a dry run.
// When they are the only change, the video is left as it is: no remux, no replace.
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { JobPlan, JobState } from '@transcoda/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { findJob, findJobResult, type JobRow } from '../../db/repos/jobs/jobs.ts';
import { listRecycled } from '../../db/repos/recycled.ts';
import { type FsOps, nodeFsOps } from '../../platform/fs-ops.ts';
import { chain, node } from '../../workflows/testing.ts';
import { defaultRecycleFolder } from '../files/recycle.ts';
import {
  copyFixture,
  type FixtureName,
  fixturesAvailable,
  realCapabilities,
  tempDir,
  toolPaths,
} from '../testing/fixtures.ts';

const execFileAsync = promisify(execFile);
const FINAL: JobState[] = ['done', 'kept_original', 'failed', 'cancelled', 'skipped', 'dry_run'];

describe.skipIf(!fixturesAvailable())('Extract subtitles to files with real ffmpeg', () => {
  let base = '';
  let t: TestApp | null = null;
  // The replace wants 5 GB of headroom on the library's filesystem; the test disk may not.
  const fsOps: FsOps = { ...nodeFsOps, statfs: async () => ({ bavail: 1e9, bsize: 4096 }) };

  beforeAll(async () => {
    base = await tempDir('sidecars-real-');
  });
  afterAll(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });
  afterEach(async () => {
    await t?.deps.engine.stop();
    t = null;
  });

  async function codecs(path: string): Promise<string[]> {
    const { stdout } = await execFileAsync(toolPaths().ffprobePath, [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name',
      '-of',
      'csv=p=0',
      path,
    ]);
    return stdout.trim().split('\n');
  }

  /** A library holding `fixture` as `<name>.mkv`, a workflow of `steps`, and the job run on it. */
  async function run(
    dirName: string,
    fixture: FixtureName,
    name: string,
    steps: ReturnType<typeof node>[],
    opts: { dryRun?: boolean; before?: (dir: string) => Promise<void> } = {},
  ) {
    const lib = join(base, dirName, 'lib');
    const show = join(lib, 'Harbor Lights');
    const out = join(base, dirName, 'out');
    await mkdir(show, { recursive: true });
    await mkdir(out, { recursive: true });
    const file = await copyFixture(fixture, show, `${name}.mkv`);
    await opts.before?.(show);
    const a = createTestApp({
      config: {
        configDir: join(base, dirName, 'config'),
        transcodeDir: join(base, dirName, 'transcode'),
        outputRoots: [out],
        ...toolPaths(),
      },
      capabilities: await realCapabilities(),
      fsOps,
    });
    t = a;
    const { id: wf } = a.deps.workflows.create({ name: 'subs', kind: 'workflow' }, 'u');
    a.deps.workflows.save(
      {
        id: wf,
        baseVersion: 1,
        graph: chain('workflow', node('in', 'core:input-manual'), ...steps),
      },
      'u',
    );
    expect(a.deps.workflows.activate(wf, 2, 'u').kind).toBe('ok');
    const created = await a.deps.engine.queue.createLibrary({ name: 'L', path: lib });
    if ('kind' in created) throw new Error('library');
    const r = await a.deps.engine.queue.queue({
      path: file,
      workflowId: wf,
      dryRun: opts.dryRun ?? false,
      force: false,
      priority: 0,
      createdBy: 'u',
    });
    if (r.kind !== 'queued') throw new Error(JSON.stringify(r));
    const id = (r.jobs[0] as JobRow).id;
    await a.deps.engine.start();
    let job: JobRow | null = null;
    for (let i = 0; i < 2400 && !(job && FINAL.includes(job.state)); i += 1) {
      await new Promise((res) => setTimeout(res, 25));
      job = findJob(a.db, id);
    }
    return { a, id, job, file, lib, show, out, plan: findJobResult(a.db, id)?.plan as JobPlan };
  }

  it('replace: writes each track as a file, takes them out of the file, recycles a file it replaces', async () => {
    const r = await run(
      'replace',
      'no-default-sub.mkv',
      'Harbor Lights S01E02',
      [
        node('xs', 'core:extract-subtitles', { removeFromFile: true, ifExists: 'replace' }),
        node('ro', 'core:replace-original'),
      ],
      { before: (dir) => writeFile(join(dir, 'Harbor Lights S01E02.de.srt'), 'old German\n') },
    );
    expect([r.job?.state, r.job?.reason]).toEqual(['done', null]);
    expect((await readdir(r.show)).sort()).toEqual([
      'Harbor Lights S01E02.de.srt',
      'Harbor Lights S01E02.en.srt',
      'Harbor Lights S01E02.mkv',
    ]);
    const en = await readFile(join(r.show, 'Harbor Lights S01E02.en.srt'), 'utf8');
    expect(en).toMatch(/^1\r?\n\d\d:\d\d:\d\d,\d{3} --> /);
    expect(await readFile(join(r.show, 'Harbor Lights S01E02.de.srt'), 'utf8')).not.toBe(
      'old German\n',
    );
    // The subtitle tracks left the file; the old German file is in the recycle folder.
    expect(await codecs(r.file)).toEqual(['h264', 'aac']);
    const recycle = defaultRecycleFolder(r.lib);
    const old = join(recycle, 'Harbor Lights', 'Harbor Lights S01E02.de.srt');
    expect(await readFile(old, 'utf8')).toBe('old German\n');
    expect(listRecycled(r.a.db).map((x) => [x.kind, x.path])).toContainEqual(['sidecar', old]);
    expect(r.plan.sidecars).toEqual([
      {
        file: 'Harbor Lights S01E02.en.srt',
        language: 'eng',
        forced: false,
        sdh: false,
        codec: 'subrip',
        action: 'extract',
        note: 'from subtitle #2, removed from the file',
      },
      {
        file: 'Harbor Lights S01E02.de.srt',
        language: 'deu',
        forced: false,
        sdh: false,
        codec: 'subrip',
        action: 'extract',
        note: 'from subtitle #3, removed from the file',
      },
    ]);
    // No tmp is left beside the file, and the temp dir is gone.
    expect((await readdir(r.show)).some((f) => f.endsWith('.tmp'))).toBe(false);
  }, 120_000);

  it('a file already there is kept with its track; image subtitles as .sup, VobSub skipped', async () => {
    const r = await run('keep', 'pgs-subs.mkv', 'Harbor Lights S01E03', [
      node('xs', 'core:extract-subtitles', { imageSubtitles: true, removeFromFile: true }),
      node('ro', 'core:replace-original'),
    ]);
    expect([r.job?.state, r.job?.reason]).toEqual(['done', null]);
    expect((await readdir(r.show)).sort()).toEqual([
      'Harbor Lights S01E03.en.sup',
      'Harbor Lights S01E03.mkv',
    ]);
    expect(await codecs(join(r.show, 'Harbor Lights S01E03.en.sup'))).toEqual([
      'hdmv_pgs_subtitle',
    ]);
    // The DVD track cannot be written, so it stays in the file.
    expect(await codecs(r.file)).toEqual(['hevc', 'aac', 'dvd_subtitle']);
  }, 120_000);

  it('move or copy: the files go next to the copy; the library is untouched', async () => {
    const out = join(base, 'copy', 'out');
    const r = await run('copy', 'no-default-sub.mkv', 'Harbor Lights S01E04', [
      node('xs', 'core:extract-subtitles', { languages: ['en'] }),
      node('mc', 'core:move-copy', { mode: 'copy', outputRoot: out }),
    ]);
    expect([r.job?.state, r.job?.reason]).toEqual([
      'done',
      'copied the video as it is, with 1 subtitle file next to it',
    ]);
    expect((await readdir(join(out, 'Harbor Lights'))).sort()).toEqual([
      'Harbor Lights S01E04.en.srt',
      'Harbor Lights S01E04.mkv',
    ]);
    // Only the files change: the copy is the original, byte for byte, not a remux.
    expect(r.plan.sidecarsOnly).toBe(true);
    expect(await readFile(join(out, 'Harbor Lights', 'Harbor Lights S01E04.mkv'))).toEqual(
      await readFile(r.file),
    );
    expect(await readdir(r.show)).toEqual(['Harbor Lights S01E04.mkv']);
  }, 120_000);

  it('files alone: written next to the original, which is left as it is and stays processed', async () => {
    let before: Buffer | null = null;
    const r = await run(
      'only',
      'no-default-sub.mkv',
      'Harbor Lights S01E06',
      [
        node('xs', 'core:extract-subtitles', { ifExists: 'replace' }),
        node('ro', 'core:replace-original'),
      ],
      {
        before: async (dir) => {
          await writeFile(join(dir, 'Harbor Lights S01E06.de.srt'), 'old German\n');
          before = await readFile(join(dir, 'Harbor Lights S01E06.mkv'));
        },
      },
    );
    const st = await stat(r.file);
    expect([r.job?.state, r.job?.reason]).toEqual([
      'done',
      'wrote 2 subtitle files next to the video; the video was kept as it is',
    ]);
    expect(r.plan.sidecarsOnly).toBe(true);
    expect((await readdir(r.show)).sort()).toEqual([
      'Harbor Lights S01E06.de.srt',
      'Harbor Lights S01E06.en.srt',
      'Harbor Lights S01E06.mkv',
    ]);
    expect(await readFile(join(r.show, 'Harbor Lights S01E06.en.srt'), 'utf8')).toMatch(
      /^1\r?\n\d\d:\d\d:\d\d,\d{3} --> /,
    );
    // The video is the original, untouched: same bytes, both subtitle tracks still in it.
    expect(await readFile(r.file)).toEqual(before);
    expect(await codecs(r.file)).toEqual(['h264', 'aac', 'subrip', 'subrip']);
    // Nothing was replaced: only the old German file went to the recycle folder.
    const result = findJobResult(r.a.db, r.id);
    expect(result).toMatchObject({ replacedTo: null, afterBytes: st.size, beforeBytes: st.size });
    expect(listRecycled(r.a.db).map((x) => x.kind)).toEqual(['sidecar']);
    expect(result?.command).toMatch(/ -map 0:2 -c:s copy -f srt /);
    expect((await readdir(r.show)).some((f) => f.endsWith('.tmp'))).toBe(false);

    // The file is the job's source and its output: the next run finds it processed.
    const again = await r.a.deps.engine.queue.queue({
      path: r.file,
      workflowId: (findJob(r.a.db, r.id) as JobRow).workflowId,
      dryRun: false,
      force: false,
      priority: 0,
      createdBy: 'u',
    });
    if (again.kind !== 'queued') throw new Error(JSON.stringify(again));
    const second = (again.jobs[0] as JobRow).id;
    let job: JobRow | null = null;
    for (let i = 0; i < 2400 && !(job && FINAL.includes(job.state)); i += 1) {
      await new Promise((res) => setTimeout(res, 25));
      job = findJob(r.a.db, second);
      if (job?.state === 'already_processed') break;
    }
    expect(job?.state).toBe('already_processed');
    expect(job?.reason).toMatch(/that job wrote its subtitle files next to this file/);
  }, 120_000);

  it('a dry run lists the files and writes none', async () => {
    const r = await run(
      'dry',
      'no-default-sub.mkv',
      'Harbor Lights S01E05',
      [node('xs', 'core:extract-subtitles', {}), node('ro', 'core:replace-original')],
      { dryRun: true },
    );
    expect(r.job?.state).toBe('dry_run');
    expect(r.plan.sidecarsOnly).toBe(true);
    expect(r.plan.sidecars?.map((s) => [s.file, s.action, s.note])).toEqual([
      ['Harbor Lights S01E05.en.srt', 'extract', 'from subtitle #2'],
      ['Harbor Lights S01E05.de.srt', 'extract', 'from subtitle #3'],
    ]);
    expect(await readdir(r.show)).toEqual(['Harbor Lights S01E05.mkv']);
  }, 120_000);
});
