import type { StreamPlan } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf } from '../testing/builders.ts';
import {
  defaultDuration,
  dolbyVisionFile,
  dolbyVisionNote,
  dolbyVisionProblem,
  doviToolConvertArgs,
  mkvmergeArgs,
} from './dolby-vision.ts';
import { diffFromProbe, isIdentity, modelFromProbe, renderArgs } from './model.ts';

const MEL = { from: 7, to: '8.1', enhancementLayer: 'mel' } as const;

const probe = probeOf([
  { type: 'video', codec: 'hevc', hdr: 'dolby-vision', frameRate: 24000 / 1001 },
  { type: 'audio', codec: 'truehd', language: 'eng', default: true },
  { type: 'subtitle', codec: 'hdmv_pgs_subtitle', language: 'eng' },
]);

/** The probe's identity model with video #0 converted. */
function converting(container: 'mkv' | 'mp4' = 'mkv', over: Partial<StreamPlan> = {}) {
  const model = modelFromProbe(probe);
  model.container = container;
  const video = model.streams[0] as StreamPlan;
  Object.assign(video, { dolbyVision: MEL, ...over });
  return model;
}

describe('defaultDuration', () => {
  it('writes NTSC rates as exact fractions and others as frames per second', () => {
    expect(defaultDuration(24000 / 1001)).toBe('24000/1001p');
    expect(defaultDuration(30000 / 1001)).toBe('30000/1001p');
    expect(defaultDuration(60000 / 1001)).toBe('60000/1001p');
    expect(defaultDuration(24)).toBe('24p');
    expect(defaultDuration(25)).toBe('25p');
    expect(defaultDuration(12.5)).toBe('12.5p');
  });

  it('has none for an unknown or unusable rate', () => {
    for (const r of [null, 0, -24, Number.NaN, Number.POSITIVE_INFINITY, 1000]) {
      expect(defaultDuration(r)).toBeNull();
    }
  });
});

describe('the conversion commands', () => {
  it('dovi_tool converts with mode 2 and drops the enhancement layer', () => {
    expect(doviToolConvertArgs('/t/in.hevc', '/t/out.hevc')).toEqual([
      '--mode',
      '2',
      'convert',
      '--discard',
      '--input',
      '/t/in.hevc',
      '--output',
      '/t/out.hevc',
    ]);
  });

  it('mkvmerge gets the frame rate, or there is no command', () => {
    expect(mkvmergeArgs('/t/in.hevc', '/t/out.mkv', 24000 / 1001)).toEqual([
      '--quiet',
      '--output',
      '/t/out.mkv',
      '--default-duration',
      '0:24000/1001p',
      '/t/in.hevc',
    ]);
    expect(mkvmergeArgs('/t/in.hevc', '/t/out.mkv', null)).toBeNull();
  });

  it('the converted file sits next to the output', () => {
    expect(dolbyVisionFile('/transcode/j1/output.mkv', 3)).toBe('/transcode/j1/dolby-vision-3.mkv');
  });
});

describe('the plan', () => {
  it('a conversion is a change, and the diff says what is dropped', () => {
    expect(isIdentity(modelFromProbe(probe), probe)).toBe(true);
    expect(isIdentity(converting(), probe)).toBe(false);
    expect(diffFromProbe(converting(), probe)).toEqual([
      'video #0: Dolby Vision profile 7 → 8.1 (minimal enhancement layer dropped)',
    ]);
    expect(dolbyVisionNote({ ...MEL, enhancementLayer: 'fel' })).toBe(
      'Dolby Vision profile 7 → 8.1 (full enhancement layer dropped: its detail is lost)',
    );
  });

  it('only a copied HEVC video of the source can be converted', () => {
    const video = (over: Partial<StreamPlan>) =>
      ({ ...(converting().streams[0] as StreamPlan), ...over }) as StreamPlan;
    expect(dolbyVisionProblem(video({}))).toBeNull();
    expect(dolbyVisionProblem(video({ dolbyVision: undefined }))).toBeNull();
    expect(dolbyVisionProblem(video({ mode: 'convert', encoder: 'libx265' }))).toMatch(
      /video #0 is encoded/,
    );
    expect(dolbyVisionProblem(video({ codec: 'h264' }))).toMatch(/not an HEVC video/);
    expect(dolbyVisionProblem(video({ input: 1, sourceIndex: -1 }))).toMatch(/not an HEVC video/);
    const odd = { ...MEL, from: 5 } as unknown as StreamPlan['dolbyVision'];
    expect(dolbyVisionProblem(video({ dolbyVision: odd }))).toMatch(/unsupported/);
  });
});

describe('render', () => {
  const r = (model: ReturnType<typeof converting>) =>
    renderArgs({ model, input: '/lib/Harbor Lights.mkv', output: '/transcode/j1/output.mkv' });

  it('reads the converted video from its file, and everything else from the source', () => {
    const args = r(converting());
    const inputs = args.flatMap((a, i) => (a === '-i' ? [args[i + 1]] : []));
    expect(inputs).toEqual(['/lib/Harbor Lights.mkv', '/transcode/j1/dolby-vision-0.mkv']);
    const maps = args.flatMap((a, i) => (a === '-map' ? [args[i + 1]] : []));
    expect(maps).toEqual(['1:0', '0:1', '0:2']);
    // Chapters and the file's tags still come from the source.
    expect(args.join(' ')).toContain('-map_metadata 0 -map_chapters 0');
    expect(args).toContain('-c:0');
    expect(args[args.indexOf('-c:0') + 1]).toBe('copy');
    expect(args).not.toContain('-strict');
  });

  it('asks the mp4 muxer for the Dolby Vision box', () => {
    const model = converting('mp4');
    // mp4 cannot hold PGS: drop it, as fitToContainer would.
    (model.streams[2] as StreamPlan).keep = false;
    const args = r(model);
    expect(args.slice(args.indexOf('-strict'), args.indexOf('-strict') + 2)).toEqual([
      '-strict',
      'unofficial',
    ]);
    expect(args.indexOf('-strict')).toBeLessThan(args.indexOf('-f', args.indexOf('-map_chapters')));
  });

  it('refuses a conversion of an encoded stream', () => {
    expect(() => r(converting('mkv', { mode: 'convert', encoder: 'libx265' }))).toThrow(
      /encoded and cannot be converted/,
    );
  });
});
