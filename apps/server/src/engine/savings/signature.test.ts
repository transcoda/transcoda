import { describe, expect, it } from 'vitest';
import { renderCommandLine } from '../model/model.ts';
import { commandArgs, signatureKey, signatureOf } from './signature.ts';

describe('signatureOf', () => {
  it('reads the first video encode and the flags of its output stream', () => {
    const args = [
      '-i',
      '/in.mkv',
      '-map',
      '0:0',
      '-map',
      '0:1',
      '-c:0',
      'libx265',
      '-crf:0',
      '24',
      '-preset:0',
      'medium',
      '-pix_fmt:0',
      'yuv420p10le',
      '-metadata:s:0',
      'language=und',
      '-disposition:0',
      'default',
      '-c:1',
      'aac',
      '-b:1',
      '160k',
      '-ac:1',
      '2',
      '/out.mkv',
    ];
    expect(signatureOf(args)).toEqual({
      encoder: 'libx265',
      settings: ['crf 24', 'preset medium', '10-bit'],
    });
  });

  it('keeps scaling and deinterlacing, and leaves out a crop and the GPU it ran on', () => {
    const cpu = signatureOf([
      '-c:0',
      'hevc_nvenc',
      '-cq:0',
      '28',
      '-gpu:0',
      '1',
      '-filter:0',
      'bwdif=mode=send_frame:parity=auto:deint=all,crop=w=1920:h=800:x=0:y=140,scale=w=1280:h=534',
    ]);
    expect(cpu).toEqual({
      encoder: 'hevc_nvenc',
      settings: ['cq 28', 'deinterlace', 'scale 1280x534'],
    });
    const qsv = signatureOf([
      '-c:0',
      'hevc_qsv',
      '-global_quality:0',
      '25',
      '-filter:0',
      'vpp_qsv=deinterlace=2:cw=1920:ch=800:cx=0:cy=140:format=p010',
    ]);
    expect(qsv?.settings).toEqual(['global_quality 25', 'deinterlace', '10-bit']);
    // The same encode converted on the CPU compares equal.
    const cpuQsv = signatureOf([
      '-c:0',
      'hevc_qsv',
      '-global_quality:0',
      '25',
      '-filter:0',
      'bwdif=mode=send_frame:parity=auto:deint=all',
      '-pix_fmt:0',
      'p010le',
    ]);
    expect(cpuQsv).toEqual(qsv);
  });

  it('leaves out the source-derived bitrate cap, and keeps a bitrate that was chosen', () => {
    const key = (args: string[]) => {
      const s = signatureOf(args);
      if (!s) throw new Error('no signature');
      return signatureKey(s);
    };
    // Never increase bitrate caps each encode at its own source's bitrate.
    const x265 = (kbps: number) => [
      '-c:0',
      'libx265',
      '-crf:0',
      '24',
      '-maxrate:0',
      `${kbps}k`,
      '-bufsize:0',
      `${kbps * 2}k`,
      '-preset:0',
      'medium',
    ];
    expect(signatureOf(x265(8000))?.settings).toEqual(['crf 24', 'preset medium']);
    expect(key(x265(8000))).toBe(key(x265(12_345)));
    // QSV and VA-API set a target 1k under the cap, NVENC a zero target: source-derived too.
    const qsv = (kbps: number) => [
      '-c:0',
      'hevc_qsv',
      '-global_quality:0',
      '25',
      '-b:0',
      `${kbps - 1}k`,
      '-maxrate:0',
      `${kbps}k`,
      '-bufsize:0',
      `${kbps * 2}k`,
    ];
    expect(signatureOf(qsv(8000))?.settings).toEqual(['global_quality 25']);
    expect(key(qsv(8000))).toBe(key(qsv(5000)));
    const vaapi = (kbps: number) => [
      '-c:0',
      'hevc_vaapi',
      '-global_quality:0',
      '25',
      '-b:0',
      `${kbps - 1}k`,
      '-maxrate:0',
      `${kbps}k`,
    ];
    expect(key(vaapi(8000))).toBe(key(vaapi(5000)));
    const nvenc = (kbps: number) => [
      '-c:0',
      'hevc_nvenc',
      '-rc:0',
      'vbr',
      '-cq:0',
      '28',
      '-b:0',
      '0',
      '-maxrate:0',
      `${kbps}k`,
      '-bufsize:0',
      `${kbps * 2}k`,
    ];
    expect(signatureOf(nvenc(8000))?.settings).toEqual(['rc vbr', 'cq 28']);
    // libaom takes the cap as the bitrate beside its crf (constrained quality).
    const aom = (kbps: string) => ['-c:0', 'libaom-av1', '-crf:0', '30', '-b:0', kbps];
    expect(key(aom('8000k'))).toBe(key(aom('5000k')));
    expect(key(aom('8000k'))).toBe(key(aom('0')));
    // A quality still splits kinds, and so does a target bitrate the workflow sets.
    expect(key(x265(8000))).not.toBe(key(['-c:0', 'libx265', '-crf:0', '26']));
    expect(key(['-c:0', 'libx265', '-b:0', '4000k'])).not.toBe(
      key(['-c:0', 'libx265', '-b:0', '6000k']),
    );
  });

  it('is null for arguments that encode no video', () => {
    expect(signatureOf(['-c:0', 'copy', '-c:1', 'aac', '-b:1', '128k'])).toBeNull();
    expect(signatureOf([])).toBeNull();
  });

  it('compares two signatures by encoder and every setting', () => {
    const a = signatureOf(['-c:0', 'libx265', '-crf:0', '24']);
    const b = signatureOf(['-c:1', 'libx265', '-crf:1', '24']);
    const c = signatureOf(['-c:0', 'libx265', '-crf:0', '26']);
    if (!a || !b || !c) throw new Error('no signature');
    expect(signatureKey(a)).toBe(signatureKey(b));
    expect(signatureKey(a)).not.toBe(signatureKey(c));
  });
});

describe('commandArgs', () => {
  it('reads back a stored command line, quotes and all', () => {
    const args = ['-i', "/media/Otter and Finch's Show.mkv", '-metadata:s:0', 'title=', '/o.mkv'];
    expect(commandArgs(renderCommandLine('/usr/bin/ffmpeg', args))).toEqual([
      '/usr/bin/ffmpeg',
      ...args,
    ]);
  });
});
