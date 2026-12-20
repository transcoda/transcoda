import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StreamPlan } from '@transcoda/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobRow } from '../../db/repos/jobs/jobs.ts';
import { modelFromProbe } from '../model/model.ts';
import type { JobControl } from '../queue/scheduler.ts';
import { probeOf } from '../testing/builders.ts';
import { tempDir } from '../testing/fixtures.ts';
import type { PipelineCore } from './core.ts';
import { convertDolbyVision, dolbyVisionTimeoutMs } from './dolby-vision.ts';
import { type Prepared, Stop } from './types.ts';

const probe = probeOf(
  [
    { type: 'video', codec: 'hevc', hdr: 'dolby-vision', frameRate: 24000 / 1001 },
    { type: 'audio', codec: 'truehd', language: 'eng', default: true },
  ],
  { sizeBytes: 50_000_000_000 },
);

let dir: string;
beforeEach(async () => {
  dir = await tempDir('dv-pass-');
});
afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await rm(dir, { recursive: true, force: true });
});

interface Call {
  file: string;
  args: string[];
  timeoutMs: number | undefined;
}

/**
 * A core whose exec writes each step's output file (so the pass can remove the one before) and
 * fails the tool named in `failing` with `err`.
 */
function fakeCore(failing?: string, err?: unknown) {
  const calls: Call[] = [];
  const progress: unknown[] = [];
  const core = {
    deps: {
      config: { ffmpegPath: 'ffmpeg', doviToolPath: 'dovi_tool', mkvmergePath: 'mkvmerge' },
    },
    exec: async (file: string, args: string[], _signal: AbortSignal, timeoutMs?: number) => {
      calls.push({ file, args, timeoutMs });
      const out = file === 'ffmpeg' ? args.at(-1) : args[args.indexOf('--output') + 1];
      if (out) await writeFile(out, 'x');
      if (file === failing) throw err;
      return { stdout: '', stderr: '' };
    },
    update: (job: JobRow, _ctl: JobControl, patch: { progress?: unknown }) => {
      progress.push(patch.progress);
      return job;
    },
    stopIfAborted: (ctl: JobControl) => {
      if (ctl.signal.aborted) throw new Stop();
    },
  };
  return { core: core as unknown as PipelineCore, calls, progress };
}

function prepared(convert = true): Prepared {
  const model = modelFromProbe(probe);
  if (convert) {
    (model.streams[0] as StreamPlan).dolbyVision = { from: 7, to: '8.1', enhancementLayer: 'mel' };
  }
  return {
    model,
    probe,
    realPath: '/lib/Harbor Lights (2031).mkv',
    tempDir: dir,
    outputPath: join(dir, 'output.mkv'),
  } as unknown as Prepared;
}

const job = { id: 'j1' } as JobRow;
const ctl = (signal = new AbortController().signal) => ({ signal }) as unknown as JobControl;

describe('convertDolbyVision', () => {
  it('copies the stream out, converts it and puts it into the file the render reads', async () => {
    const { core, calls, progress } = fakeCore();
    expect(await convertDolbyVision(core, job, ctl(), prepared())).toBeNull();
    expect(calls.map((c) => c.file)).toEqual(['ffmpeg', 'dovi_tool', 'mkvmerge']);
    const [extract, convert, merge] = calls;
    expect(extract?.args).toContain('hevc_mp4toannexb');
    expect(extract?.args.at(-1)).toBe(join(dir, 'dolby-vision-0.hevc'));
    expect(convert?.args).toEqual([
      '--mode',
      '2',
      'convert',
      '--discard',
      '--input',
      join(dir, 'dolby-vision-0.hevc'),
      '--output',
      join(dir, 'dolby-vision-0.8.1.hevc'),
    ]);
    expect(merge?.args).toEqual([
      '--quiet',
      '--output',
      join(dir, 'dolby-vision-0.mkv'),
      '--default-duration',
      '0:24000/1001p',
      join(dir, 'dolby-vision-0.8.1.hevc'),
    ]);
    // A 50 GB source gets well over an hour per step.
    expect(calls.every((c) => c.timeoutMs === dolbyVisionTimeoutMs(50_000_000_000))).toBe(true);
    expect(dolbyVisionTimeoutMs(50_000_000_000)).toBe(5_600_000);
    // Only the converted file is left; the progress says what runs, then clears.
    expect(await readdir(dir)).toEqual(['dolby-vision-0.mkv']);
    expect(progress).toEqual([expect.objectContaining({ measure: 'dolby-vision' }), null]);
  });

  it('does nothing for a plan without a conversion', async () => {
    const { core, calls } = fakeCore();
    expect(await convertDolbyVision(core, job, ctl(), prepared(false))).toBeNull();
    expect(calls).toEqual([]);
  });

  it('a failed step is retried once, with the tool and its last line in the reason', async () => {
    const err = Object.assign(new Error('Command failed: dovi_tool'), {
      stderr: 'Parsing HEVC file...\nError: invalid RPU\n',
    });
    const { core } = fakeCore('dovi_tool', err);
    expect(await convertDolbyVision(core, job, ctl(), prepared())).toEqual({
      kind: 'fail',
      failure: {
        code: 'encode',
        retry: true,
        reason: 'converting the Dolby Vision of video #0: dovi_tool failed: Error: invalid RPU',
      },
    });
  });

  it('mkvmerge exiting 1 only warned: the file is written', async () => {
    const warned = Object.assign(new Error('Command failed: mkvmerge'), { code: 1 });
    const { core } = fakeCore('mkvmerge', warned);
    expect(await convertDolbyVision(core, job, ctl(), prepared())).toBeNull();
  });

  it('a cancel stops the job', async () => {
    const abort = new AbortController();
    abort.abort();
    const { core } = fakeCore('ffmpeg', new Error('aborted'));
    await expect(convertDolbyVision(core, job, ctl(abort.signal), prepared())).rejects.toThrow(
      Stop,
    );
  });
});
