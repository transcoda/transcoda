import type { SidecarOutput } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import {
  isPlainFileName,
  sidecarExtractArgs,
  sidecarFormatOf,
  sidecarOutputLines,
  sidecarTempPath,
} from './sidecar-outputs.ts';

const out = (over: Partial<SidecarOutput>): SidecarOutput => ({
  sourceIndex: 2,
  file: 'Example.en.srt',
  codec: 'copy',
  format: 'srt',
  ifExists: 'keep',
  label: { language: 'eng', forced: false, sdh: false, codec: 'subrip' },
  ...over,
});

describe('sidecar outputs', () => {
  it('writes text and PGS tracks; VobSub and DVB cannot be written', () => {
    expect(sidecarFormatOf('subrip')).toEqual({ format: 'srt', codec: 'copy', ext: 'srt' });
    expect(sidecarFormatOf('mov_text')).toEqual({ format: 'srt', codec: 'srt', ext: 'srt' });
    expect(sidecarFormatOf('ass')).toEqual({ format: 'ass', codec: 'copy', ext: 'ass' });
    expect(sidecarFormatOf('ssa')).toEqual({ format: 'ass', codec: 'ass', ext: 'ass' });
    expect(sidecarFormatOf('webvtt')).toEqual({ format: 'webvtt', codec: 'copy', ext: 'vtt' });
    expect(sidecarFormatOf('hdmv_pgs_subtitle')).toEqual({
      format: 'sup',
      codec: 'copy',
      ext: 'sup',
    });
    expect(sidecarFormatOf('dvd_subtitle')).toBeNull();
    expect(sidecarFormatOf('dvb_subtitle')).toBeNull();
  });

  it('a file name holds no folder and is not hidden', () => {
    expect(isPlainFileName('Example Show S01E03.en.srt')).toBe(true);
    for (const bad of [
      '',
      '.',
      '..',
      '../x.srt',
      'a/b.srt',
      'a\\b.srt',
      '.hidden.srt',
      'a\0.srt',
    ]) {
      expect(isPlainFileName(bad)).toBe(false);
    }
    expect(isPlainFileName(`${'a'.repeat(252)}.srt`)).toBe(false);
  });

  it('extracts every file in one run, each its own output', () => {
    const outputs = [
      out({}),
      out({ sourceIndex: 4, file: 'Example.de.forced.srt', codec: 'srt' }),
      out({ sourceIndex: 5, file: 'Example.fr.sup', format: 'sup' }),
    ];
    const paths = outputs.map((o, n) => sidecarTempPath('/t/job', n, o));
    expect(paths).toEqual(['/t/job/extract-1.srt', '/t/job/extract-2.srt', '/t/job/extract-3.sup']);
    expect(sidecarExtractArgs('/lib/Example.mkv', outputs, paths)).toEqual([
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      '/lib/Example.mkv',
      '-map',
      '0:2',
      '-c:s',
      'copy',
      '-f',
      'srt',
      '/t/job/extract-1.srt',
      '-map',
      '0:4',
      '-c:s',
      'srt',
      '-f',
      'srt',
      '/t/job/extract-2.srt',
      '-map',
      '0:5',
      '-c:s',
      'copy',
      '-f',
      'sup',
      '/t/job/extract-3.sup',
    ]);
    expect(sidecarTempPath('/t/job', 0, out({ format: 'webvtt' }))).toBe('/t/job/extract-1.vtt');
  });

  it('says what it writes in the diff', () => {
    expect(
      sidecarOutputLines({
        container: 'mkv',
        streams: [],
        targets: [],
        inputArgs: [],
        globalArgs: [],
        sidecarOutputs: [
          out({}),
          out({
            sourceIndex: 3,
            file: 'E.en.srt',
            codec: 'srt',
            label: { ...out({}).label, codec: 'mov_text' },
          }),
        ],
      }),
    ).toEqual([
      'write subtitle #2 to Example.en.srt',
      'write subtitle #3 to E.en.srt (convert mov_text→srt)',
    ]);
  });
});
