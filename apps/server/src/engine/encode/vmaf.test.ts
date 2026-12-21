import { describe, expect, it } from 'vitest';
import type { Exec } from '../../capabilities/ffmpeg.ts';
import {
  parseVmafScore,
  sampleSegments,
  scoreVmaf,
  VmafError,
  type VmafInput,
  vmafArgs,
  vmafGraph,
  vmafModelFor,
} from './vmaf.ts';

const input = (over: Partial<VmafInput> = {}): VmafInput => ({
  reference: '/media/source.mkv',
  referenceStream: 0,
  distorted: '/transcode/out.mkv',
  distortedStream: 0,
  size: { width: 1920, height: 800 },
  segments: 'full',
  durationSeconds: 100,
  ...over,
});

describe('vmafModelFor', () => {
  it('takes the 4K model only above 2560x1440', () => {
    expect(vmafModelFor({ width: 1920, height: 1080 })).toBe('vmaf_v0.6.1');
    expect(vmafModelFor({ width: 2560, height: 1440 })).toBe('vmaf_v0.6.1');
    expect(vmafModelFor({ width: 3840, height: 1600 })).toBe('vmaf_4k_v0.6.1');
    expect(vmafModelFor({ width: 1440, height: 2560 })).toBe('vmaf_4k_v0.6.1');
  });
});

describe('sampleSegments', () => {
  it('spreads segments over the file, each in the middle of its slice', () => {
    expect(sampleSegments(100, 4, 5)).toEqual([
      { start: 10, duration: 5 },
      { start: 35, duration: 5 },
      { start: 60, duration: 5 },
      { start: 85, duration: 5 },
    ]);
  });

  it('scores a file shorter than the segments whole', () => {
    expect(sampleSegments(12, 4, 5)).toEqual([{ start: 0, duration: 12 }]);
  });

  it('never returns an empty list or a negative start', () => {
    for (const [d, n, l] of [
      [0, 3, 2],
      [-1, 3, 2],
      [Number.NaN, 3, 2],
      [10, 0, 2],
      [7200, 6, 4],
    ] as const) {
      const segs = sampleSegments(d, n, l);
      expect(segs.length).toBeGreaterThan(0);
      for (const s of segs) {
        expect(s.start).toBeGreaterThanOrEqual(0);
        expect(s.duration).toBeGreaterThan(0);
      }
    }
  });
});

describe('vmafGraph', () => {
  it('brings the reference to the output size, the distorted picture first', () => {
    const g = vmafGraph(input({ referenceStream: 1, distortedStream: 0 }), 'vmaf_v0.6.1');
    expect(g).toMatch(/^\[0:0\]setpts=PTS-STARTPTS,format=yuv420p\[dist\];/);
    expect(g).toContain(
      '[1:1]scale=w=1920:h=800:flags=bicubic,setpts=PTS-STARTPTS,format=yuv420p[ref]',
    );
    expect(g).toMatch(/;\[dist\]\[ref\]libvmaf=model=version=vmaf_v0\.6\.1:n_threads=\d+$/);
  });

  it('runs the encode filters on the reference before the size (#228)', () => {
    const g = vmafGraph(
      input({
        size: { width: 1280, height: 534 },
        filters: {
          deinterlace: true,
          crop: { width: 1920, height: 800, x: 0, y: 140 },
          scale: { width: 1280, height: 534 },
        },
      }),
      'vmaf_v0.6.1',
    );
    expect(g).toContain(
      '[1:0]bwdif=mode=send_frame:parity=auto:deint=all,crop=w=1920:h=800:x=0:y=140,scale=w=1280:h=534,scale=w=1280:h=534:flags=bicubic,',
    );
  });
});

describe('vmafGraph: an upscale by round trip', () => {
  it('scales the result back to the source size with lanczos; the reference keeps its size', () => {
    const g = vmafGraph(
      input({
        size: { width: 1440, height: 1080 },
        roundtrip: { width: 720, height: 480 },
        filters: { deinterlace: true, scale: { width: 1440, height: 1080 } },
      }),
      'vmaf_v0.6.1neg',
    );
    expect(g.split(';')).toEqual([
      '[0:0]scale=w=720:h=480:flags=lanczos,setsar=1,setpts=PTS-STARTPTS,format=yuv420p[dist]',
      '[1:0]bwdif=mode=send_frame:parity=auto:deint=all,setsar=1,setpts=PTS-STARTPTS,format=yuv420p[ref]',
      expect.stringMatching(
        /^\[dist\]\[ref\]libvmaf=model=version=vmaf_v0\.6\.1neg:n_threads=\d+$/,
      ),
    ]);
  });

  it('a crop stays on the reference, and no filters at all is just the square pixels', () => {
    const cropped = vmafGraph(
      input({
        size: { width: 1920, height: 800 },
        roundtrip: { width: 720, height: 300 },
        filters: {
          crop: { width: 720, height: 300, x: 0, y: 90 },
          scale: { width: 1920, height: 800 },
        },
      }),
      'vmaf_v0.6.1neg',
    );
    expect(cropped).toContain('[1:0]crop=w=720:h=300:x=0:y=90,setsar=1,');
    const plain = vmafGraph(input({ roundtrip: { width: 720, height: 480 } }), 'vmaf_v0.6.1neg');
    expect(plain).toContain('[1:0]setsar=1,setpts=PTS-STARTPTS,format=yuv420p[ref]');
  });

  it('scores with the NEG model and says so', async () => {
    const r = await scoreVmaf(
      input({ size: { width: 3840, height: 2160 }, roundtrip: { width: 1280, height: 720 } }),
      { ffmpegPath: 'f', exec: fakeExec([95.5]) },
    );
    expect([r.model, r.mode, r.score]).toEqual(['vmaf_v0.6.1neg', 'roundtrip', 95.5]);
  });
});

describe('vmafArgs', () => {
  it('seeks both inputs to the segment, and reads whole files for a full score', () => {
    const seg = vmafArgs(input(), 'vmaf_v0.6.1', { start: 12.5, duration: 4 });
    const at = ['-ss', '12.500', '-t', '4.000', '-i'];
    expect(seg.join(' ')).toContain(
      `${at.join(' ')} /transcode/out.mkv ${at.join(' ')} /media/source.mkv`,
    );
    const full = vmafArgs(input(), 'vmaf_v0.6.1', null);
    expect(full).not.toContain('-ss');
    expect(full.slice(-6)).toEqual(['-an', '-sn', '-dn', '-f', 'null', '-']);
    expect(full).toEqual(expect.arrayContaining(['-progress', 'pipe:1', '-nostdin']));
  });

  it("reads a segment's own file from its start, against the source seeked to it", () => {
    const sample = { start: 30, duration: 6, distorted: '/transcode/quality-sample-2.mkv' };
    const args = vmafArgs(input(), 'vmaf_v0.6.1', sample);
    expect(args.join(' ')).toContain(
      '-t 6.000 -i /transcode/quality-sample-2.mkv -ss 30.000 -t 6.000 -i /media/source.mkv',
    );
    expect(args).not.toContain('/transcode/out.mkv');
  });
});

describe('parseVmafScore', () => {
  it('reads the last score libvmaf printed, clamped to 0..100', () => {
    expect(parseVmafScore('[Parsed_libvmaf_2 @ 0x1] VMAF score: 93.421875\n')).toBe(93.421875);
    expect(parseVmafScore('VMAF score: 50\nVMAF score: 70.5\n')).toBe(70.5);
    expect(parseVmafScore('VMAF score: 100.000001')).toBe(100);
    expect(parseVmafScore('no score here')).toBeNull();
  });
});

/** An exec that prints `scores` in turn and one progress block per run at `outTime`. */
function fakeExec(scores: (number | Error)[], outTime = 2): Exec & { runs: string[][] } {
  const runs: string[][] = [];
  const exec: Exec = async (_file, args, opts) => {
    runs.push(args);
    opts?.onStdout?.(`out_time_us=${outTime * 1_000_000}\nprogress=continue\n`);
    const next = scores.shift();
    if (next instanceof Error) throw next;
    return { stdout: '', stderr: next === undefined ? '' : `VMAF score: ${next}\n` };
  };
  return Object.assign(exec, { runs });
}

describe('scoreVmaf', () => {
  it('scores each segment on its own and weights the mean by length', async () => {
    const exec = fakeExec([90, 96]);
    const seen: number[] = [];
    const r = await scoreVmaf(
      input({
        segments: [
          { start: 10, duration: 4 },
          { start: 50, duration: 2 },
        ],
      }),
      { ffmpegPath: 'ffmpeg-vmaf', exec, onProgress: (f) => seen.push(f) },
    );
    expect(exec.runs).toHaveLength(2);
    expect(r).toEqual({
      score: 92,
      model: 'vmaf_v0.6.1',
      mode: 'direct',
      segments: [
        { start: 10, duration: 4, score: 90 },
        { start: 50, duration: 2, score: 96 },
      ],
    });
    // Half of the first segment, its end, then the second (2 s of 2 s) and its end.
    expect(seen).toEqual([0.25, 0.5, 1, 1]);
  });

  it('reports a full score against the file duration', async () => {
    const seen: number[] = [];
    const r = await scoreVmaf(input(), {
      ffmpegPath: 'f',
      exec: fakeExec([88.123], 25),
      onProgress: (f) => seen.push(f),
    });
    expect(r.score).toBe(88.12);
    expect(r.segments).toEqual([{ start: 0, duration: null, score: 88.12 }]);
    expect(seen).toEqual([0.25, 1]);
  });

  it('a run without a score or a failing run is a VmafError; an abort stays an abort', async () => {
    await expect(scoreVmaf(input(), { ffmpegPath: 'f', exec: fakeExec([]) })).rejects.toThrow(
      new VmafError('VMAF scoring printed no score'),
    );
    const failed = Object.assign(new Error('Command failed'), {
      stderr:
        'a\nb\n[Parsed_libvmaf_0 @ 0x1] could not load libvmaf model\nError : Invalid argument\n',
    });
    await expect(scoreVmaf(input(), { ffmpegPath: 'f', exec: fakeExec([failed]) })).rejects.toThrow(
      /VMAF scoring failed: b \| .*could not load libvmaf model \| Error/,
    );
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    await expect(scoreVmaf(input(), { ffmpegPath: 'f', exec: fakeExec([abort]) })).rejects.toBe(
      abort,
    );
  });

  it('the 4K model for a 4K output', async () => {
    const exec = fakeExec([95]);
    const r = await scoreVmaf(input({ size: { width: 3840, height: 2160 } }), {
      ffmpegPath: 'f',
      exec,
    });
    expect(r.model).toBe('vmaf_4k_v0.6.1');
    expect(exec.runs[0]?.join(' ')).toContain('libvmaf=model=version=vmaf_4k_v0.6.1');
  });
});
