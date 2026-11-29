import type { StreamPlan } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf } from '../testing/builders.ts';
import {
  checkLoudnessTarget,
  type LoudnessMeasured,
  loudnessFilter,
  loudnessKey,
  loudnessMeasureArgs,
  loudnessStreams,
  measurementUsable,
} from './loudness.ts';
import { modelFromProbe } from './model.ts';

const target = { integrated: -16, truePeak: -2, range: 11 };

/** A normalized stereo aac copy of audio #1 (a 5.1 track). */
function normalized(change: Partial<StreamPlan> = {}): StreamPlan {
  const model = modelFromProbe(
    probeOf([{ type: 'video' }, { type: 'audio', codec: 'eac3', channels: 6 }]),
  );
  return {
    ...(model.streams[1] as StreamPlan),
    mode: 'convert',
    codec: 'aac',
    encoder: 'aac',
    bitrateKbps: 160,
    channels: 2,
    loudness: target,
    ...change,
  };
}

const measured: LoudnessMeasured = {
  integrated: -27.61,
  truePeak: -4.47,
  range: 18.06,
  threshold: -38.2,
  offset: 0.583,
};

describe('loudnessFilter', () => {
  it('downmixes, normalizes with the measured values and goes back to 48 kHz', () => {
    expect(loudnessFilter(normalized(), measured)).toBe(
      'aformat=channel_layouts=stereo,' +
        'loudnorm=I=-16:TP=-2:LRA=11:measured_I=-27.61:measured_TP=-4.47:measured_LRA=18.06' +
        ':measured_thresh=-38.2:offset=0.58:linear=true,aresample=48000',
    );
  });

  it('without a measurement it is loudnorm in one pass', () => {
    expect(loudnessFilter(normalized(), null)).toBe(
      'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,aresample=48000',
    );
  });

  it('a mono track is measured as mono; a kept channel count needs no downmix', () => {
    expect(loudnessFilter(normalized({ channels: 1 }), null)).toMatch(
      /^aformat=channel_layouts=mono,loudnorm=/,
    );
    expect(loudnessFilter(normalized({ channels: null }), null)).toMatch(/^loudnorm=/);
  });
});

describe('loudnessMeasureArgs', () => {
  it('reads the one source track through the same downmix, into nothing', () => {
    expect(loudnessMeasureArgs('/lib/Film.mkv', normalized())).toEqual([
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-progress',
      'pipe:1',
      '-loglevel',
      'info',
      '-i',
      '/lib/Film.mkv',
      '-map',
      '0:1',
      '-filter:a',
      'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ]);
  });
});

describe('loudnessKey', () => {
  it('pairs streams that measure the same: one source, one downmix, one set of targets', () => {
    const a = normalized();
    expect(loudnessKey({ ...a, title: 'other', default: false })).toBe(loudnessKey(a));
    expect(loudnessKey({ ...a, channels: 1 })).not.toBe(loudnessKey(a));
    expect(loudnessKey({ ...a, sourceIndex: 2 })).not.toBe(loudnessKey(a));
    expect(loudnessKey({ ...a, loudness: { ...target, integrated: -23 } })).not.toBe(
      loudnessKey(a),
    );
  });
});

describe('loudnessStreams', () => {
  it('only kept audio with targets', () => {
    const a = normalized();
    const streams = [a, { ...a, keep: false }, normalized({ loudness: undefined })];
    expect(loudnessStreams(streams)).toEqual([a]);
  });
});

describe('checks', () => {
  it('targets loudnorm cannot take are refused', () => {
    expect(checkLoudnessTarget(target)).toBeNull();
    expect(checkLoudnessTarget({ ...target, integrated: -4 })).toMatch(/integrated/);
    expect(checkLoudnessTarget({ ...target, truePeak: Number.NaN })).toMatch(/truePeak/);
    expect(checkLoudnessTarget({ ...target, range: 51 })).toMatch(/range/);
    expect(checkLoudnessTarget('loud' as unknown as typeof target)).toMatch(/targets/);
  });

  it('a measurement of silence (-inf) is not usable', () => {
    expect(measurementUsable(measured)).toBe(true);
    expect(measurementUsable({ ...measured, integrated: -Infinity })).toBe(false);
    expect(measurementUsable({ ...measured, truePeak: Number.NaN })).toBe(false);
    expect(measurementUsable({ ...measured, threshold: -120 })).toBe(false);
  });
});
