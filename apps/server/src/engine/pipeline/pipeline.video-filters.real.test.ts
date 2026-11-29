// Encode video's picture settings through the whole pipeline with the real ffmpeg: a letterboxed,
// interlaced 720p source is deinterlaced, cropped and scaled, and the dry run plans the same.
import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { JobState } from '@transcoda/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { findJob, findJobResult, type JobRow } from '../../db/repos/jobs/jobs.ts';
import { type FsOps, nodeFsOps } from '../../platform/fs-ops.ts';
import { chain, node } from '../../workflows/testing.ts';
import { probeFile } from '../media/probe.ts';
import { fixturesAvailable, realCapabilities, tempDir, toolPaths } from '../testing/fixtures.ts';

const execFileAsync = promisify(execFile);
const FINAL: JobState[] = ['done', 'kept_original', 'failed', 'cancelled', 'skipped', 'dry_run'];

describe.skipIf(!fixturesAvailable())('Encode video picture settings with real ffmpeg', () => {
  let base = '';
  let t: TestApp | null = null;
  // The replace wants 5 GiB of headroom on the library's filesystem; the test disk may not.
  const fsOps: FsOps = { ...nodeFsOps, statfs: async () => ({ bavail: 1e9, bsize: 4096 }) };

  beforeAll(async () => {
    base = await tempDir('pipeline-filters-');
  });
  afterAll(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });
  afterEach(async () => {
    await t?.deps.engine.stop();
    t = null;
  });

  /** 12 s of 1280x544 picture in a 1280x720 frame (black bars of 88), coded interlaced (tff). */
  async function letterboxedInterlaced(path: string): Promise<void> {
    await execFileAsync(toolPaths().ffmpegPath, [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x544:rate=25:duration=12',
      '-vf',
      'pad=1280:720:0:88:black,setfield=tff',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-flags',
      '+ildct+ilme',
      '-x264-params',
      'tff=1',
      '-pix_fmt',
      'yuv420p',
      path,
    ]);
  }

  async function app(libRoot: string): Promise<{ a: TestApp; wf: string }> {
    const a = createTestApp({
      config: {
        configDir: join(base, `config-${Math.random()}`),
        transcodeDir: join(base, `transcode-${Math.random()}`),
        ...toolPaths(),
      },
      capabilities: await realCapabilities(),
      fsOps,
    });
    t = a;
    const { id: wf } = a.deps.workflows.create({ name: 'picture', kind: 'workflow' }, 'u');
    a.deps.workflows.save(
      {
        id: wf,
        baseVersion: 1,
        graph: chain(
          'workflow',
          node('in', 'core:input-manual'),
          node('ev', 'core:encode-video', {
            codec: 'h264',
            encoder: 'libx264',
            preset: 'ultrafast',
            skipIf: 'never',
            maxResolution: '480p',
            deinterlace: 'auto',
            crop: 'auto',
          }),
          node('ro', 'core:replace-original'),
        ),
      },
      'u',
    );
    expect(a.deps.workflows.activate(wf, 2, 'u').kind).toBe('ok');
    const lib = await a.deps.engine.queue.createLibrary({ name: 'L', path: libRoot });
    if ('kind' in lib) throw new Error('library');
    return { a, wf };
  }

  async function run(a: TestApp, wf: string, path: string, dryRun: boolean): Promise<JobRow> {
    const r = await a.deps.engine.queue.queue({
      path,
      workflowId: wf,
      dryRun,
      force: false,
      priority: 0,
      createdBy: 'u',
    });
    if (r.kind !== 'queued') throw new Error(JSON.stringify(r));
    const id = (r.jobs[0] as JobRow).id;
    await a.deps.engine.start();
    for (let i = 0; i < 2400; i += 1) {
      const row = findJob(a.db, id);
      if (row && FINAL.includes(row.state)) return row;
      await new Promise((res) => setTimeout(res, 25));
    }
    throw new Error('job did not finish');
  }

  it('the dry run plans the crop, deinterlace and scale; the run writes them', async () => {
    const lib = join(base, 'lib');
    await mkdir(lib, { recursive: true });
    const file = join(lib, 'Harbor Lights.mkv');
    await letterboxedInterlaced(file);
    const before = await probeFile(file, toolPaths());
    expect(before.streams[0]).toMatchObject({ width: 1280, height: 720, interlaced: true });

    const { a, wf } = await app(lib);
    const dry = await run(a, wf, file, true);
    expect([dry.state, dry.reason]).toEqual(['dry_run', null]);
    const planned = findJobResult(a.db, dry.id);
    const video = planned?.plan?.streams.find((s) => s.type === 'video');
    expect(video?.note).toMatch(
      /^convert h264→h264 \(libx264 .*\), deinterlace, crop to 1280x544 at 0,88, scale to 854x362$/,
    );
    expect(planned?.command).toContain(
      'bwdif=mode=send_frame:parity=auto:deint=all,crop=w=1280:h=544:x=0:y=88,scale=w=854:h=362',
    );

    const job = await run(a, wf, file, false);
    expect([job.state, job.reason]).toEqual(['done', null]);
    const after = await probeFile(file, toolPaths());
    expect(after.streams[0]).toMatchObject({ width: 854, height: 362 });
    expect(after.streams[0]?.interlaced).toBeUndefined();
  }, 120_000);
});
