import { describe, expect, it } from 'vitest';
import type { Exec } from '../../capabilities/ffmpeg.ts';
import { combineCrops, cropDetectArgs, detectCrop, lastCrop } from './crop-detect.ts';

const line = (w: number, h: number, x: number, y: number) =>
  `[Parsed_cropdetect_0 @ 0x1] x1:0 x2:0 y1:0 y2:0 w:${w} h:${h} x:${x} y:${y} pts:1 t:0.04 limit:0.094 crop=${w}:${h}:${x}:${y}\n`;

const base = {
  path: '/lib/a.mkv',
  ffmpegPath: 'ffmpeg',
  streamIndex: 0,
  width: 1920,
  height: 1080,
  durationSeconds: 600,
};

describe('crop detection', () => {
  it('reads the last crop cropdetect logged', () => {
    expect(lastCrop(line(1920, 1080, 0, 0) + line(1920, 800, 0, 140))).toEqual({
      width: 1920,
      height: 800,
      x: 0,
      y: 140,
    });
    expect(lastCrop('nothing here')).toBeNull();
  });

  it('keeps what any sample shows, on even edges', () => {
    expect(
      combineCrops(
        [
          { width: 1920, height: 800, x: 0, y: 140 },
          { width: 1920, height: 804, x: 0, y: 137 },
        ],
        1920,
        1080,
      ),
    ).toEqual({ width: 1920, height: 806, x: 0, y: 136 });
  });

  it('leaves out black scenes; no bars or no usable sample is no crop', () => {
    const dark = { width: 64, height: 32, x: 900, y: 500 };
    const black = { width: -1904, height: -1064, x: 1912, y: 1072 };
    expect(
      combineCrops([dark, black, { width: 1440, height: 1080, x: 240, y: 0 }], 1920, 1080),
    ).toEqual({ width: 1440, height: 1080, x: 240, y: 0 });
    expect(combineCrops([dark, black], 1920, 1080)).toBeNull();
    expect(combineCrops([{ width: 1920, height: 1080, x: 0, y: 0 }], 1920, 1080)).toBeNull();
  });

  it('samples five points through the file, the stream mapped, two seconds each', async () => {
    const calls: string[][] = [];
    const exec: Exec = async (_file, args) => {
      calls.push(args);
      return { stdout: '', stderr: line(1920, 800, 0, 140) };
    };
    expect(await detectCrop({ ...base, streamIndex: 2, exec })).toEqual({
      kind: 'found',
      crop: { width: 1920, height: 800, x: 0, y: 140 },
    });
    expect(calls.map((a) => a[a.indexOf('-ss') + 1])).toEqual([
      '60.000',
      '180.000',
      '300.000',
      '420.000',
      '540.000',
    ]);
    expect(calls[0]).toEqual(cropDetectArgs({ ...base, streamIndex: 2, exec }, 60));
    expect(calls[0]?.slice(calls[0].indexOf('-map'), calls[0].indexOf('-map') + 4)).toEqual([
      '-map',
      '0:2',
      '-t',
      '2',
    ]);
  });

  it('a short clip is read once from the start; a failed read is an error', async () => {
    const starts: string[] = [];
    const ok: Exec = async (_f, args) => {
      starts.push(args[args.indexOf('-ss') + 1] ?? '');
      return { stdout: '', stderr: line(1920, 1080, 0, 0) };
    };
    expect(await detectCrop({ ...base, durationSeconds: 5, exec: ok })).toEqual({ kind: 'none' });
    expect(starts).toEqual(['0.000']);
    const failing: Exec = async () => {
      throw new Error('ffmpeg exited with 1\nInput/output error');
    };
    expect(await detectCrop({ ...base, exec: failing })).toEqual({
      kind: 'error',
      message: 'Input/output error',
    });
  });
});
