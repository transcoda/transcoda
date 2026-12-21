// The VMAF probe against a real ffmpeg: in the e2e container the bundled scoring ffmpeg (it must be
// there, with its three models), elsewhere the local one when it has libvmaf; and the image's encoder,
// jellyfin-ffmpeg, which has none.
import { describe, expect, it } from 'vitest';
import { toolPaths, vmafFfmpegPath } from '../engine/testing/fixtures.ts';
import { makeExec } from './ffmpeg.ts';
import { probeVmaf } from './vmaf.ts';

const exec = makeExec({ timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
const inContainer = process.env.TRANSCODA_E2E_CONTAINER === '1';

describe.skipIf(!inContainer)('in the e2e container', () => {
  it('the bundled scoring ffmpeg is there, with libvmaf and its three built-in models', async () => {
    expect(await probeVmaf(vmafFfmpegPath(), exec)).toMatchObject({
      available: true,
      path: '/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg',
      version: expect.stringMatching(/^n8\.1/),
      models: ['vmaf_v0.6.1', 'vmaf_4k_v0.6.1', 'vmaf_v0.6.1neg'],
    });
  }, 60_000);

  it('jellyfin-ffmpeg, the encoder, has no libvmaf: the reason the second ffmpeg exists', async () => {
    expect(await probeVmaf(toolPaths().ffmpegPath, exec)).toEqual({
      available: false,
      path: toolPaths().ffmpegPath,
      error: 'this ffmpeg has no libvmaf filter',
    });
  }, 60_000);
});

it('a scoring ffmpeg that does not exist is unavailable, never a throw', async () => {
  const r = await probeVmaf('/nonexistent/ffmpeg-vmaf/ffmpeg', exec);
  expect(r).toMatchObject({ available: false, path: '/nonexistent/ffmpeg-vmaf/ffmpeg' });
});
