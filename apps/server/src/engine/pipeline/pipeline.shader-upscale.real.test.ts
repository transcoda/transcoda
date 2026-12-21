// Encode video's shader upscale (FSRCNNX, Anime4K) through the whole pipeline with the real ffmpeg.
// The e2e container has no GPU: a workflow that names a shader method is refused there, with the
// probe's reason. Its Chromium ships SwiftShader, a Vulkan device on the CPU that the probe counts
// as unusable (too slow to use); told it is usable, the job runs libplacebo with the image's
// shaders on it, as on a GPU, and the result verifies.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Capabilities } from '@transcoda/contract';
import type { JobState } from '@transcoda/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import { makeExec } from '../../capabilities/ffmpeg.ts';
import { probeVulkan } from '../../capabilities/vulkan.ts';
import { findJob, findJobResult, type JobRow } from '../../db/repos/jobs/jobs.ts';
import { DEFAULT_SHADERS_DIR } from '../../platform/config.ts';
import { type FsOps, nodeFsOps } from '../../platform/fs-ops.ts';
import { chain, node } from '../../workflows/testing.ts';
import { probeFile } from '../media/probe.ts';
import { fixturesAvailable, realCapabilities, tempDir, toolPaths } from '../testing/fixtures.ts';

const execFileAsync = promisify(execFile);
const FINAL: JobState[] = ['done', 'kept_original', 'failed', 'cancelled', 'skipped', 'dry_run'];
const inContainer = process.env.TRANSCODA_E2E_CONTAINER === '1';

/** Chromium's SwiftShader Vulkan driver in the Playwright image, or null. */
function swiftShader(): string | null {
  const root = '/ms-playwright';
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root)) {
    const icd = join(root, dir, 'chrome-linux64', 'vk_swiftshader_icd.json');
    if (existsSync(icd)) return icd;
  }
  return null;
}

describe.skipIf(!fixturesAvailable() || !inContainer)('shader upscale with real ffmpeg', () => {
  let base = '';
  let t: TestApp | null = null;
  const fsOps: FsOps = { ...nodeFsOps, statfs: async () => ({ bavail: 1e9, bsize: 4096 }) };

  beforeAll(async () => {
    base = await tempDir('pipeline-shaders-');
  });
  afterAll(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });
  afterEach(async () => {
    await t?.deps.engine.stop();
    t = null;
    delete process.env.VK_ICD_FILENAMES;
  });

  /** 1 s of 360x240 at 10 fps (3:2, square pixels): small, so SwiftShader keeps up. */
  async function smallSource(path: string): Promise<void> {
    await execFileAsync(toolPaths().ffmpegPath, [
      ...['-nostdin', '-v', 'error', '-y', '-f', 'lavfi'],
      ...['-i', 'testsrc2=size=360x240:rate=10:duration=1'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path],
    ]);
  }

  async function app(libRoot: string, capabilities: Capabilities) {
    const a = createTestApp({
      config: {
        configDir: join(base, `config-${Math.random()}`),
        transcodeDir: join(base, `transcode-${Math.random()}`),
        ...toolPaths(),
      },
      capabilities,
      fsOps,
    });
    t = a;
    const { id: wf } = a.deps.workflows.create({ name: 'shader', kind: 'workflow' }, 'u');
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
            upscaleTo: '720p',
            upscaleMethod: 'fsrcnnx',
          }),
          node('ro', 'core:replace-original'),
        ),
      },
      'u',
    );
    const lib = await a.deps.engine.queue.createLibrary({ name: 'L', path: libRoot });
    if ('kind' in lib) throw new Error('library');
    return { a, wf, activated: a.deps.workflows.activate(wf, 2, 'u') };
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
    for (let i = 0; i < 9600; i += 1) {
      const row = findJob(a.db, id);
      if (row && FINAL.includes(row.state)) return row;
      await new Promise((res) => setTimeout(res, 25));
    }
    throw new Error('job did not finish');
  }

  it('the probe finds no usable Vulkan device here, and a shader method cannot be activated', async () => {
    const real = await realCapabilities();
    if (!real.available) throw new Error('ffmpeg');
    const exec = makeExec({ timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    const vulkan = await probeVulkan({
      ffmpeg: real.path,
      filters: real.filters,
      gpus: [],
      shadersDir: DEFAULT_SHADERS_DIR,
      exec,
    });
    expect(vulkan).toEqual([{ gpuId: null, available: false, error: expect.any(String) }]);
    const lib = join(base, 'lib-refused');
    await mkdir(lib, { recursive: true });
    const { activated } = await app(lib, { ...real, vulkan });
    expect(activated.kind).not.toBe('ok');
    expect(JSON.stringify(activated)).toContain('FSRCNNX upscaling needs a Vulkan GPU');
  }, 120_000);

  it('SwiftShader counts as a software device, so the probe calls it unusable', async () => {
    const icd = swiftShader();
    // The test image ships Chromium's SwiftShader: without it these tests would pass unchecked.
    if (icd === null) throw new Error('no SwiftShader Vulkan driver in the test image');
    process.env.VK_ICD_FILENAMES = icd;
    const real = await realCapabilities();
    if (!real.available) throw new Error('ffmpeg');
    const exec = makeExec({ timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
    const vulkan = await probeVulkan({
      ffmpeg: real.path,
      filters: real.filters,
      gpus: [],
      shadersDir: DEFAULT_SHADERS_DIR,
      exec,
    });
    expect(vulkan).toEqual([
      {
        gpuId: null,
        available: false,
        error: expect.stringMatching(/^only a software Vulkan device \(SwiftShader/),
      },
    ]);
  }, 180_000);

  it('upscales with FSRCNNX on the Vulkan device, and the result verifies', async () => {
    const icd = swiftShader();
    // The test image ships Chromium's SwiftShader: without it these tests would pass unchecked.
    if (icd === null) throw new Error('no SwiftShader Vulkan driver in the test image');
    process.env.VK_ICD_FILENAMES = icd;
    const real = await realCapabilities();
    if (!real.available) throw new Error('ffmpeg');
    const lib = join(base, 'lib-up');
    await mkdir(lib, { recursive: true });
    const file = join(lib, 'Quiet Harbor.mkv');
    await smallSource(file);
    const vulkan = [{ gpuId: null, available: true as const, device: 'SwiftShader Device' }];
    const { a, wf, activated } = await app(lib, { ...real, vulkan });
    expect(activated.kind).toBe('ok');

    const dry = await run(a, wf, file, true);
    expect([dry.state, dry.reason]).toEqual(['dry_run', null]);
    const planned = findJobResult(a.db, dry.id);
    expect(planned?.plan?.streams.find((s) => s.type === 'video')?.note).toMatch(
      /, upscale to 1080x720 \(fsrcnnx\)$/,
    );
    expect(planned?.command).toContain('-init_hw_device vulkan=vk -filter_hw_device vk');
    expect(planned?.command).toContain(
      `format=nv12,hwupload,libplacebo=w=1080:h=720:format=nv12:upscaler=ewa_lanczos:custom_shader_path=${DEFAULT_SHADERS_DIR}/FSRCNNX_x2_8-0-4-1.glsl,hwdownload,format=nv12,setsar=1`,
    );

    const job = await run(a, wf, file, false);
    expect([job.state, job.reason]).toEqual(['done', null]);
    const after = await probeFile(file, toolPaths());
    expect(after.streams[0]).toMatchObject({ width: 1080, height: 720 });
  }, 600_000);
});
