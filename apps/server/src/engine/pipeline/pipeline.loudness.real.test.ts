// Two-pass loudness normalization with the real spawner, ffprobe and ffmpeg: Encode audio adds a
// stereo copy of a quiet 5.1 track, measured first and then normalized to the target loudness.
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
import { parseLoudnorm } from '../encode/loudness.ts';
import { fixturesAvailable, realCapabilities, tempDir, toolPaths } from '../testing/fixtures.ts';

const execFileAsync = promisify(execFile);
const FINAL: JobState[] = ['done', 'kept_original', 'failed', 'cancelled', 'skipped'];

describe.skipIf(!fixturesAvailable())('loudness normalization with real ffmpeg', () => {
  let base = '';
  let t: TestApp | null = null;
  // The replace wants 5 GB of headroom on the library's filesystem; the test disk may not.
  const fsOps: FsOps = { ...nodeFsOps, statfs: async () => ({ bavail: 1e9, bsize: 4096 }) };

  beforeAll(async () => {
    base = await tempDir('loudness-real-');
  });
  afterAll(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });
  afterEach(async () => {
    await t?.deps.engine.stop();
    t = null;
  });

  async function ffmpeg(args: string[]): Promise<string> {
    const { stderr } = await execFileAsync(toolPaths().ffmpegPath, ['-nostdin', '-y', ...args], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stderr;
  }

  /** The integrated loudness of audio track `n` of `path`, as loudnorm measures it. */
  async function loudnessOf(path: string, n: number): Promise<number> {
    const stderr = await ffmpeg([
      '-hide_banner',
      '-i',
      path,
      '-map',
      `0:a:${n}`,
      '-filter:a',
      'loudnorm=print_format=json',
      '-f',
      'null',
      '-',
    ]);
    const m = parseLoudnorm(stderr.split('\n'));
    if (m === null || m === 'silent') throw new Error(`not measured: ${stderr}`);
    return m.integrated;
  }

  type Probe = {
    streams: {
      codec_type: string;
      codec_name: string;
      channels?: number;
      sample_rate?: string;
      tags?: { language?: string; title?: string };
      disposition: { default: number };
    }[];
  };
  async function probe(path: string): Promise<Probe> {
    const { stdout } = await execFileAsync(toolPaths().ffprobePath, [
      '-v',
      'error',
      '-show_streams',
      '-of',
      'json',
      path,
    ]);
    return JSON.parse(stdout) as Probe;
  }

  it('adds a stereo copy at -16 LUFS next to the untouched quiet 5.1 track', async () => {
    const lib = join(base, 'lib');
    await mkdir(lib, { recursive: true });
    const file = join(lib, 'harbor-lights.mkv');
    // Quiet dialogue in the center, quieter effects around it: a 5.1 mix well below -16 LUFS.
    const surround =
      'aevalsrc=0.02*sin(2*PI*330*t)|0.02*sin(2*PI*330*t)|0.08*sin(2*PI*220*t)*(1+0.5*sin(2*PI*0.5*t))' +
      '|0|0.01*sin(2*PI*440*t)|0.01*sin(2*PI*440*t):s=48000:c=5.1:d=8';
    await ffmpeg([
      ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=8'],
      ...['-f', 'lavfi', '-i', surround],
      ...['-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast'],
      ...['-c:a', 'ac3', '-b:a', '448k', '-metadata:s:a:0', 'language=eng'],
      ...['-disposition:a:0', 'default', file],
    ]);
    const before = await loudnessOf(file, 0);
    expect(before).toBeLessThan(-24);

    const a = createTestApp({
      config: {
        configDir: join(base, 'config'),
        transcodeDir: join(base, 'transcode'),
        ...toolPaths(),
      },
      capabilities: await realCapabilities(),
      fsOps,
    });
    t = a;
    const { id: wf } = a.deps.workflows.create({ name: 'loudness', kind: 'workflow' }, 'u');
    a.deps.workflows.save(
      {
        id: wf,
        baseVersion: 1,
        graph: chain(
          'workflow',
          node('in', 'core:input-manual'),
          node('ea', 'core:encode-audio', { normalizeLoudness: true }),
          node('ro', 'core:replace-original'),
        ),
      },
      'u',
    );
    expect(a.deps.workflows.activate(wf, 2, 'u').kind).toBe('ok');
    const library = await a.deps.engine.queue.createLibrary({ name: 'L', path: lib });
    if ('kind' in library) throw new Error('library');
    const r = await a.deps.engine.queue.queue({
      path: file,
      workflowId: wf,
      dryRun: false,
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
    expect(job).toMatchObject({ state: 'done' });
    // The encode ran with the values the measure pass found.
    expect(findJobResult(a.db, id)?.command).toMatch(/loudnorm=I=-16:TP=-2:LRA=11:measured_I=-/);

    const after = await probe(file);
    expect(
      after.streams.map((s) => [
        s.codec_type,
        s.codec_name,
        s.channels ?? null,
        s.tags?.language ?? null,
        s.tags?.title ?? null,
        s.disposition.default,
      ]),
    ).toEqual([
      ['video', 'h264', null, null, null, expect.any(Number)],
      ['audio', 'ac3', 6, 'eng', null, 0],
      ['audio', 'aac', 2, 'eng', 'Normalized', 1],
    ]);
    expect(after.streams[2]?.sample_rate).toBe('48000');
    // The original track is as it was; the copy is at the target, within loudnorm's accuracy.
    expect(await loudnessOf(file, 0)).toBeCloseTo(before, 0);
    expect(Math.abs((await loudnessOf(file, 1)) + 16)).toBeLessThan(1);
  }, 120_000);
});
