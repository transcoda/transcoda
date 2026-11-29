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
