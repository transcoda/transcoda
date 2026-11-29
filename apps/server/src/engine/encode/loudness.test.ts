import { describe, expect, it } from 'vitest';
import { parseLoudnorm } from './loudness.ts';

/** The end of a measure pass's stderr, as ffmpeg 9 prints it at `-loglevel info`. */
const STDERR = [
  '  Stream #0:0(eng): Audio: pcm_s16le, 192000 Hz, stereo, s16, 6144 kb/s (default)',
  '[Parsed_loudnorm_1 @ 0x8aec3cfc0] ',
  '{',
  '\t"input_i" : "-27.61",',
  '\t"input_tp" : "-4.47",',
  '\t"input_lra" : "18.06",',
  '\t"input_thresh" : "-38.20",',
  '\t"output_i" : "-16.31",',
  '\t"output_tp" : "-2.00",',
  '\t"output_lra" : "9.20",',
  '\t"output_thresh" : "-26.80",',
  '\t"normalization_type" : "dynamic",',
  '\t"target_offset" : "0.31"',
  '}',
  '[out#0/null @ 0x8aec3c900] video:0KiB audio:2256KiB subtitle:0KiB other streams:0KiB',
];

describe('parseLoudnorm', () => {
  it('reads what loudnorm measured of its input, and the offset to the target', () => {
    expect(parseLoudnorm(STDERR)).toEqual({
      integrated: -27.61,
      truePeak: -4.47,
      range: 18.06,
      threshold: -38.2,
      offset: 0.31,
    });
  });

  it('takes the last block, with log prefixes on its lines', () => {
    const prefixed = STDERR.map((l) => `[info] ${l}`);
    const earlier = STDERR.map((l) => l.replace('-27.61', '-99.00'));
    expect(parseLoudnorm([...earlier, ...prefixed])).toMatchObject({ integrated: -27.61 });
  });

  it('a silent track measures -inf: silent', () => {
    const silence = STDERR.map((l) =>
      /input_(i|tp)"/.test(l) ? l.replace(/"-?[\d.]+"/, '"-inf"') : l,
    );
    expect(parseLoudnorm(silence)).toBe('silent');
  });

  it('no block, a broken one or one without the measured keys: null', () => {
    expect(parseLoudnorm([])).toBeNull();
    expect(parseLoudnorm(STDERR.slice(0, 5))).toBeNull();
    expect(parseLoudnorm(['{', '"input_i" : -1', '}'])).toBeNull();
    expect(parseLoudnorm(STDERR.filter((l) => !l.includes('target_offset')))).toBeNull();
    expect(parseLoudnorm(['{', '"input_i" : "12abc",', '"x": 1', '}'])).toBeNull();
  });

  it('a value that is not a number makes the block unusable: silent', () => {
    const odd = STDERR.map((l) => l.replace('"18.06"', '"18.06dB"'));
    expect(parseLoudnorm(odd)).toBe('silent');
  });
});
