// VMAF scoring with the real scoring ffmpeg (in the e2e container: the bundled BtbN build; outside
// it: the local ffmpeg when it has libvmaf). The clips are made here with the main ffmpeg.
import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeExec } from '../../capabilities/ffmpeg.ts';
import { probeVmaf } from '../../capabilities/vmaf.ts';
import { fixturesAvailable, tempDir, toolPaths, vmafFfmpegPath } from '../testing/fixtures.ts';
import { sampleSegments, scoreVmaf, type VmafInput } from './vmaf.ts';

const execFileAsync = promisify(execFile);
const exec = makeExec({ timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
const probed = await probeVmaf(vmafFfmpegPath(), exec);
const inContainer = process.env.TRANSCODA_E2E_CONTAINER === '1';

it.skipIf(!inContainer)('the e2e container has the bundled scoring ffmpeg', () => {
  expect(probed).toMatchObject({
    available: true,
    path: '/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg',
    models: ['vmaf_v0.6.1', 'vmaf_4k_v0.6.1'],
  });
});

describe.skipIf(!fixturesAvailable() || !probed.available)('scoreVmaf with real ffmpeg', () => {
  let dir = '';
  let source = '';
  const SECONDS = 8;
  beforeAll(async () => {
    dir = await tempDir('vmaf-');
    source = await encode('source.mkv', null, 'testsrc2=size=640x360:rate=25', '8');
  }, 120_000);
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** An x264 encode of `input` (a file, or a lavfi source when `lavfi` is set) at `crf`. */
  async function encode(
    name: string,
    vf: string | null,
    input: string,
    crf: string,
  ): Promise<string> {
    const out = join(dir, name);
    const lavfi = input.startsWith('testsrc2');
    await execFileAsync(toolPaths().ffmpegPath, [
      '-nostdin',
      '-v',
      'error',
      '-y',
      ...(lavfi ? ['-f', 'lavfi', '-i', `${input}:duration=${SECONDS}`] : ['-i', input]),
      ...(vf ? ['-vf', vf] : []),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      crf,
      '-pix_fmt',
      'yuv420p',
      out,
    ]);
    return out;
  }

  const base = (distorted: string, over: Partial<VmafInput> = {}): VmafInput => ({
    reference: source,
    referenceStream: 0,
    distorted,
    distortedStream: 0,
    size: { width: 640, height: 360 },
    segments: 'full',
    durationSeconds: SECONDS,
    ...over,
  });
  const deps = { ffmpegPath: vmafFfmpegPath(), exec };

  it('scores a good encode high and a starved one clearly lower', async () => {
    const good = await encode('good.mkv', null, source, '16');
    const bad = await encode('bad.mkv', null, source, '51');
    const high = await scoreVmaf(base(good), deps);
    const low = await scoreVmaf(base(bad), deps);
    expect(high.model).toBe('vmaf_v0.6.1');
    expect(high.score).toBeGreaterThan(90);
    expect(low.score).toBeLessThan(high.score - 15);
  }, 120_000);

  it('compares a cropped and scaled output with the source cropped and scaled the same way', async () => {
    const filters = {
      crop: { width: 640, height: 272, x: 0, y: 44 },
      scale: { width: 320, height: 136 },
    };
    const out = await encode('cropped.mkv', 'crop=640:272:0:44,scale=320:136', source, '16');
    const size = { width: 320, height: 136 };
    const same = await scoreVmaf(base(out, { size, filters }), deps);
    // Without the crop the reference is the whole picture squeezed to the output size.
    const squeezed = await scoreVmaf(base(out, { size, filters: { scale: filters.scale } }), deps);
    expect(same.score).toBeGreaterThan(85);
    expect(squeezed.score).toBeLessThan(same.score - 20);
  }, 120_000);

  it('scores sampled segments, each on its own, with progress up to the end', async () => {
    const good = await encode('sampled.mkv', null, source, '16');
    const seen: number[] = [];
    const segments = sampleSegments(SECONDS, 2, 2);
    const r = await scoreVmaf(base(good, { segments }), {
      ...deps,
      onProgress: (f) => seen.push(f),
    });
    expect(r.segments.map((s) => s.start)).toEqual([1, 5]);
    for (const s of r.segments) expect(s.score).toBeGreaterThan(90);
    expect(seen.at(-1)).toBe(1);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  }, 120_000);
});
