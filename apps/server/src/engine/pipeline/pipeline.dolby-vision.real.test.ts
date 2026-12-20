// Convert Dolby Vision with the real ffmpeg, dovi_tool and mkvmerge: a profile 7 file (made here)
// goes through a workflow and comes out as profile 8.1, verified and in place of the original.
//
// The clip is made with the tools themselves, not by `pnpm fixtures`: no encoder writes a Dolby
// Vision enhancement layer, so dovi_tool generates profile 8.1 metadata, rewrites it as profile 7
// with a minimal enhancement layer (its MEL mode) and puts it into an HEVC stream, and mkvmerge
// writes the configuration record. The stream has no enhancement layer data of its own; the
// conversion still reads, rewrites and drops what the metadata describes. Skipped where the
// tools are missing (the image and the real-ffmpeg check have them).
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { JobState } from '@transcoda/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { probeDolbyVisionTools } from '../../capabilities/dolby-vision.ts';
import { findJob, findJobResult, type JobRow } from '../../db/repos/jobs/jobs.ts';
import { type FsOps, nodeFsOps } from '../../platform/fs-ops.ts';
import { chain, node } from '../../workflows/testing.ts';
import { realCapabilities, tempDir, toolPaths } from '../testing/fixtures.ts';

const execFileAsync = promisify(execFile);
const FINAL: JobState[] = ['done', 'kept_original', 'failed', 'cancelled', 'skipped'];
const DOVI_TOOL = process.env.TRANSCODA_DOVI_TOOL_PATH || 'dovi_tool';
const MKVMERGE = process.env.TRANSCODA_MKVMERGE_PATH || 'mkvmerge';
const tools = await probeDolbyVisionTools({ doviTool: DOVI_TOOL, mkvmerge: MKVMERGE });

async function run(file: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, args, { maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

/** The Dolby Vision configuration record of the file's first video stream, as ffprobe reads it. */
async function doviRecord(path: string): Promise<Record<string, unknown> | undefined> {
  const out = await run(toolPaths().ffprobePath, [
    ...['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', path],
  ]);
  const stream = (JSON.parse(out) as { streams: { side_data_list?: Record<string, unknown>[] }[] })
    .streams[0];
  return stream?.side_data_list?.find((d) => d.side_data_type === 'DOVI configuration record');
}

/** Packets per stream type, counted by ffprobe. */
async function packets(path: string): Promise<Record<string, number>> {
  const out = await run(toolPaths().ffprobePath, [
    ...['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,nb_read_packets'],
    ...['-of', 'json', path],
  ]);
  const streams = (
    JSON.parse(out) as { streams: { codec_type: string; nb_read_packets: string }[] }
  ).streams;
  return Object.fromEntries(streams.map((s) => [s.codec_type, Number(s.nb_read_packets)]));
}

describe.skipIf(!tools.available)('Convert Dolby Vision with real tools', () => {
  let base = '';
  let t: TestApp | null = null;
  // The replace wants 5 GB of headroom on the library's filesystem; the test disk may not.
  const fsOps: FsOps = { ...nodeFsOps, statfs: async () => ({ bavail: 1e9, bsize: 4096 }) };

  beforeAll(async () => {
    base = await tempDir('dolby-vision-real-');
  });
  afterAll(async () => {
    await t?.deps.engine.stop();
    if (base) await rm(base, { recursive: true, force: true });
  });

  /** A 2 s, 24 fps profile 7 (MEL) clip with an AAC track, in Matroska. */
  async function profile7Clip(path: string): Promise<void> {
    const work = join(base, 'make');
    await mkdir(work, { recursive: true });
    const at = (name: string) => join(work, name);
    const { ffmpegPath } = toolPaths();
    await run(ffmpegPath, [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=24:duration=2',
      '-pix_fmt',
      'yuv420p10le',
      '-c:v',
      'libx265',
      '-preset',
      'ultrafast',
      '-x265-params',
      'log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
      '-f',
      'hevc',
      at('bl.hevc'),
    ]);
    await writeFile(
      at('generate.json'),
      JSON.stringify({
        cm_version: 'V40',
        length: 48,
        level6: {
          max_display_mastering_luminance: 1000,
          min_display_mastering_luminance: 1,
          max_content_light_level: 1000,
          max_frame_average_light_level: 400,
        },
        shots: [{ start: 0, duration: 48 }],
      }),
    );
    await writeFile(at('mel.json'), JSON.stringify({ mode: 1 }));
    await run(DOVI_TOOL, ['generate', '-j', at('generate.json'), '-p', '8.1', '-o', at('p8.rpu')]);
    await run(DOVI_TOOL, ['editor', '-i', at('p8.rpu'), '-j', at('mel.json'), '-o', at('p7.rpu')]);
    await run(DOVI_TOOL, [
      'inject-rpu',
      '-i',
      at('bl.hevc'),
      '--rpu-in',
      at('p7.rpu'),
      '-o',
      at('p7.hevc'),
    ]);
    await run(MKVMERGE, [
      '--quiet',
      '-o',
      at('p7.mkv'),
      '--default-duration',
      '0:24p',
      at('p7.hevc'),
    ]);
    await run(ffmpegPath, [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-i',
      at('p7.mkv'),
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=2',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '32k',
      '-metadata:s:a:0',
      'language=eng',
      '-disposition:a:0',
      'default',
      path,
    ]);
  }

  it('converts profile 7 to 8.1, keeps the audio and passes verify', async () => {
    const lib = join(base, 'lib');
    await mkdir(lib, { recursive: true });
    const file = join(lib, 'Harbor Lights (2031).mkv');
    await profile7Clip(file);
    expect(await doviRecord(file)).toMatchObject({ dv_profile: 7, el_present_flag: 1 });
    const before = await packets(file);

    const a = createTestApp({
      config: {
        configDir: join(base, 'config'),
        transcodeDir: join(base, 'transcode'),
        ...toolPaths(),
        doviToolPath: DOVI_TOOL,
        mkvmergePath: MKVMERGE,
      },
      capabilities: { ...(await realCapabilities()), dolbyVision: tools },
      fsOps,
    });
    t = a;
    const { id: wf } = a.deps.workflows.create({ name: 'dolby vision', kind: 'workflow' }, 'u');
    a.deps.workflows.save(
      {
        id: wf,
        baseVersion: 1,
        graph: chain(
          'workflow',
          node('in', 'core:input-manual'),
          node('dv', 'core:dolby-vision'),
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
    for (let i = 0; i < 4800 && !(job && FINAL.includes(job.state)); i += 1) {
      await new Promise((res) => setTimeout(res, 25));
      job = findJob(a.db, id);
    }
    expect(job, job?.reason ?? '').toMatchObject({ state: 'done' });
    const result = findJobResult(a.db, id);
    expect(result?.command).toContain('dolby-vision-0.mkv');

    // Profile 8.1: the HDR10 base layer with the metadata, no enhancement layer.
    expect(await doviRecord(file)).toMatchObject({
      dv_profile: 8,
      dv_bl_signal_compatibility_id: 1,
      rpu_present_flag: 1,
      el_present_flag: 0,
      bl_present_flag: 1,
    });
    // Every frame and the audio are still there.
    expect(await packets(file)).toEqual(before);
  }, 240_000);
});
