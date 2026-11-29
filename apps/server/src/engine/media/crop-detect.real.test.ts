// Crop detection with the real ffmpeg on a letterboxed clip.
import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeExec } from '../../capabilities/ffmpeg.ts';
import { fixturesAvailable, tempDir, toolPaths } from '../testing/fixtures.ts';
import { detectCrop } from './crop-detect.ts';

const execFileAsync = promisify(execFile);
const exec = makeExec({ timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });

describe.skipIf(!fixturesAvailable())('detectCrop with real ffmpeg', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await tempDir('crop-detect-');
  });
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function clip(name: string, filter: string, seconds: number): Promise<string> {
    const out = join(dir, name);
    await execFileAsync(toolPaths().ffmpegPath, [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=640x272:rate=25:duration=${seconds}`,
      '-vf',
      filter,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      out,
    ]);
    return out;
  }

  it('finds the bars of a letterboxed clip, sampled through the file', async () => {
    const path = await clip('scope.mkv', 'pad=640:360:0:44:black', 12);
    const r = await detectCrop({
      path,
      ...toolPaths(),
      streamIndex: 0,
      width: 640,
      height: 360,
      durationSeconds: 12,
      exec,
    });
    expect(r).toEqual({ kind: 'found', crop: { width: 640, height: 272, x: 0, y: 44 } });
  }, 60_000);

  it('a clip without bars is no crop', async () => {
    const path = await clip('full.mkv', 'null', 3);
    const r = await detectCrop({
      path,
      ...toolPaths(),
      streamIndex: 0,
      width: 640,
      height: 272,
      durationSeconds: 3,
      exec,
    });
    expect(r).toEqual({ kind: 'none' });
  }, 60_000);
});
