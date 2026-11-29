// A job that names a VA-API encoder, through the pipeline: the AMD GPU's render node, GPU frames,
// the retry with a CPU decode, then software.
import type { Capabilities } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import { findJob, findJobResult } from '../../db/repos/jobs/jobs.ts';
import { setSetting } from '../../db/repos/settings.ts';
import { node } from '../../workflows/testing.ts';
import { probeOf } from '../testing/builders.ts';
import {
  caps,
  fake,
  file,
  line,
  queue,
  settled,
  setup,
  spawner,
  t,
  until,
  workflow,
} from './testing.ts';

const NODE = '/dev/dri/renderD129';
const amd: Capabilities = {
  ...caps,
  encoders: ['aac', 'libx264', 'libx265', 'hevc_vaapi', 'h264_vaapi'],
  filters: ['scale', 'bwdif', 'crop', 'cropdetect', 'setsar', 'hwupload', 'scale_vaapi'],
  hwaccels: ['vaapi'],
  gpus: [
    {
      id: 'amd:0000:0c:00.0',
      vendor: 'amd',
      index: 0,
      name: 'AMD GPU 73bf',
      renderNode: NODE,
      pci: '0000:0c:00.0',
    },
  ],
};

/** Queues a 1920x1080 source through Encode video (`encoder`, 720p) and waits for its first ffmpeg. */
async function started(encoder: string, device?: string): Promise<string> {
  fake.sourceProbe = probeOf(
    [
      { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
      { type: 'audio', codec: 'aac', language: 'eng', default: true },
    ],
    { sizeBytes: 1000 },
  );
  fake.outputProbe = probeOf(
    [
      { type: 'video', codec: 'hevc', default: true, width: 1280, height: 720 },
      { type: 'audio', codec: 'aac', language: 'eng', default: true },
    ],
    { sizeBytes: 600 },
  );
  const wf = workflow(
    line(
      node('in', 'core:input-manual'),
      node('ev', 'core:encode-video', {
        codec: 'hevc',
        encoder,
        skipIf: 'never',
        maxResolution: '720p',
      }),
      node('ro', 'core:replace-original'),
    ),
  );
  if (device) setSetting(t.db, 'engine.encodeDevice', device, t.clock.now());
  const id = await queue(file(), wf);
  await t.deps.engine.start();
  await until('spawn', () => spawner.calls.length === 1);
  return id;
}

const GPU_FRAMES = `-init_hw_device vaapi=va:${NODE} -filter_hw_device va -hwaccel vaapi -hwaccel_output_format vaapi -hwaccel_device va -i`;

describe('pipeline: VA-API', () => {
  it('pinned to the AMD GPU: its render node, GPU frames, scale_vaapi; "Encoded on" names it', async () => {
    await setup({ capabilities: amd });
    const id = await started('hevc_vaapi', 'amd:0000:0c:00.0');
    const args = spawner.calls[0]?.args.join(' ') ?? '';
    expect(args).toContain(GPU_FRAMES);
    expect(args).toContain('-c:0 hevc_vaapi -rc_mode:0 CQP -qp:0 24');
    expect(args).toContain('-filter:0 hwupload,scale_vaapi=w=1280:h=720:format=nv12');
    expect(args).not.toContain('-pix_fmt:0');
    await spawner.complete({ bytes: 600 });
    const done = await settled(id);
    expect(done.state).toBe('done');
    expect(findJob(t.db, id)?.encodedOn).toBe('AMD GPU 73bf · 0c:00.0');
  });

  it('auto with only an AMD GPU: an auto encoder encodes in software (VA-API is opt-in)', async () => {
    await setup({ capabilities: amd });
    await started('auto');
    const args = spawner.calls[0]?.args.join(' ') ?? '';
    expect(args).toContain('-c:0 libx265');
    expect(args).not.toContain('_vaapi');
  });

  it('auto with only an AMD GPU and a node that names hevc_vaapi: the AMD render node', async () => {
    await setup({ capabilities: amd });
    await started('hevc_vaapi');
    expect(spawner.calls[0]?.args.join(' ')).toContain(GPU_FRAMES);
  });

  it('a failed encode with GPU frames retries on the same node decoding on the CPU, then software', async () => {
    await setup({ capabilities: amd });
    const id = await started('hevc_vaapi', 'amd:0000:0c:00.0');
    await spawner.complete({
      bytes: 0,
      code: 1,
      stderr: [
        '[Parsed_scale_vaapi_1 @ 0x5a] [error] Failed to create processing pipeline config: 12 (the requested feature is not supported).',
      ],
    });
    await until('second spawn', () => spawner.calls.length === 2);
    const args = spawner.calls[1]?.args.join(' ') ?? '';
    expect(args).toContain('-c:0 hevc_vaapi');
    expect(args).toContain(`-init_hw_device vaapi=va:${NODE} -filter_hw_device va -i`);
    expect(args).not.toContain('-hwaccel');
    expect(args).toContain('-filter:0 scale=w=1280:h=720,format=nv12,hwupload');
    await spawner.complete({
      bytes: 0,
      code: 1,
      stderr: ['[hevc_vaapi @ 0x1] [error] No usable encoding entrypoint found for profile'],
    });
    await until('software spawn', () => spawner.calls.length === 3);
    const soft = spawner.calls[2]?.args.join(' ') ?? '';
    expect(soft).toContain('-c:0 libx265');
    expect(soft).not.toContain('_vaapi');
    expect(soft).not.toContain('-init_hw_device');
    expect(soft).toContain('-filter:0 scale=w=1280:h=720 -pix_fmt:0 yuv420p');
    await spawner.complete({ bytes: 600 });
    expect((await settled(id)).state).toBe('done');
    const warnings = findJobResult(t.db, id)?.warnings ?? [];
    expect(warnings[0]).toBe(
      'the VA-API encode failed (Parsed_scale_vaapi_1: Failed to create processing pipeline config: 12 (the requested feature is not supported).); retried with the source decoded on the CPU',
    );
    expect(warnings[1]).toMatch(/encoded in software instead$/);
  });

  it('without scale_vaapi in this ffmpeg: decoded on the CPU and uploaded from the start', async () => {
    await setup({
      capabilities: {
        ...amd,
        filters: amd.available ? amd.filters.filter((f) => f !== 'scale_vaapi') : [],
      },
    });
    await started('hevc_vaapi', 'amd:0000:0c:00.0');
    const args = spawner.calls[0]?.args.join(' ') ?? '';
    expect(args).not.toContain('-hwaccel');
    expect(args).toContain('-filter:0 scale=w=1280:h=720,format=nv12,hwupload');
  });
});
