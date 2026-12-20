import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Exec } from '../../capabilities/ffmpeg.ts';
import { tempDir } from '../testing/fixtures.ts';
import {
  type DolbyVisionLayerInput,
  detectDolbyVisionLayer,
  layerSampleArgs,
  parseLayerSummary,
} from './dolby-vision-layer.ts';

/** dovi_tool's summary of a sample's RPUs, with this profile line. */
const summary = (profiles: string) =>
  `Parsing RPU file...\n\nSummary:\n  Frames: 48\n  ${profiles}\n  DM version: 1 (CM v2.9)\n`;

let scratch: string;
beforeEach(async () => {
  scratch = await tempDir('dv-layer-');
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** An exec whose dovi_tool summary for sample n is `answers[n]` (an Error fails that call). */
function fakeExec(
  answers: (string | Error)[],
): Exec & { calls: { file: string; args: string[] }[] } {
  const calls: { file: string; args: string[] }[] = [];
  let sample = -1;
  const exec: Exec = async (file, args) => {
    calls.push({ file, args });
    if (file === 'ffmpeg') {
      sample += 1;
      return { stdout: '', stderr: '' };
    }
    if (args[0] === 'extract-rpu') return { stdout: '', stderr: '' };
    const answer = answers[sample] ?? '';
    if (answer instanceof Error) throw answer;
    return { stdout: answer, stderr: '' };
  };
  return Object.assign(exec, { calls });
}

const input = (exec: Exec, durationSeconds = 6000): DolbyVisionLayerInput => ({
  path: '/lib/Harbor Lights (2031).mkv',
  ffmpegPath: 'ffmpeg',
  doviToolPath: 'dovi_tool',
  streamIndex: 0,
  durationSeconds,
  scratchDir: scratch,
  exec,
});

describe('parseLayerSummary', () => {
  it('reads the layer types on the profile line', () => {
    expect(parseLayerSummary(summary('Profile: 7 (MEL)'))).toBe('mel');
    expect(parseLayerSummary(summary('Profile: 7 (FEL)'))).toBe('fel');
    expect(parseLayerSummary(summary('Profiles: 7 (FEL, MEL), 8'))).toBe('fel');
    expect(parseLayerSummary(summary('Profile: 8'))).toBe('none');
    expect(parseLayerSummary('')).toBe('none');
  });
});

describe('detectDolbyVisionLayer', () => {
  it('reads three samples through the film and finds the minimal layer', async () => {
    const exec = fakeExec([
      summary('Profile: 7 (MEL)'),
      summary('Profile: 7 (MEL)'),
      summary('Profile: 7 (MEL)'),
    ]);
    expect(await detectDolbyVisionLayer(input(exec))).toEqual({ kind: 'mel' });
    const starts = exec.calls
      .filter((c) => c.file === 'ffmpeg')
      .map((c) => c.args[c.args.indexOf('-ss') + 1]);
    expect(starts).toEqual(['1200.000', '3000.000', '4800.000']);
    // Each sample's metadata is extracted, then summarized.
    const dovi = exec.calls.filter((c) => c.file === 'dovi_tool').map((c) => c.args[0]);
    expect(dovi).toEqual(['extract-rpu', 'info', 'extract-rpu', 'info', 'extract-rpu', 'info']);
    // The samples' folder is gone.
    expect(await readdir(scratch)).toEqual([]);
  });

  it('one sample with a full layer makes it full', async () => {
    const exec = fakeExec([
      summary('Profile: 7 (MEL)'),
      summary('Profile: 7 (FEL)'),
      summary('Profile: 7 (MEL)'),
    ]);
    expect(await detectDolbyVisionLayer(input(exec))).toEqual({ kind: 'fel' });
  });

  it('samples without profile 7 metadata find none', async () => {
    const exec = fakeExec([summary('Profile: 8'), summary('Profile: 8'), summary('Profile: 8')]);
    expect(await detectDolbyVisionLayer(input(exec))).toEqual({ kind: 'none' });
  });

  it('creates the transcode dir when no job has made it yet', async () => {
    const exec = fakeExec([summary('Profile: 7 (MEL)')]);
    const missing = join(scratch, 'transcode');
    expect(await detectDolbyVisionLayer({ ...input(exec, 5), scratchDir: missing })).toEqual({
      kind: 'mel',
    });
    expect(await readdir(missing)).toEqual([]);
  });

  it('a short file is read once, from its start', async () => {
    const exec = fakeExec([summary('Profile: 7 (MEL)')]);
    expect(await detectDolbyVisionLayer(input(exec, 5))).toEqual({ kind: 'mel' });
    const ffmpeg = exec.calls.filter((c) => c.file === 'ffmpeg');
    expect(ffmpeg).toHaveLength(1);
    expect(ffmpeg[0]?.args[ffmpeg[0].args.indexOf('-ss') + 1]).toBe('0.000');
  });

  it('a sample dovi_tool cannot read is an error with its last line, and nothing is left', async () => {
    const err = Object.assign(new Error('Command failed: dovi_tool info'), {
      stderr: 'Parsing RPU file...\nError: Invalid RPU\n',
    });
    const exec = fakeExec([err]);
    expect(await detectDolbyVisionLayer(input(exec))).toEqual({
      kind: 'error',
      message: 'dovi_tool could not read a sample: Error: Invalid RPU',
    });
    expect(await readdir(scratch)).toEqual([]);
  });

  it('copies the sample out as raw HEVC', () => {
    const args = layerSampleArgs(input(fakeExec([])), 12, '/t/s.hevc');
    expect(args.join(' ')).toContain(
      '-ss 12.000 -i /lib/Harbor Lights (2031).mkv -map 0:0 -t 2 -c:v copy -bsf:v hevc_mp4toannexb -f hevc /t/s.hevc',
    );
  });
});
