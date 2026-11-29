import type { BuildModel, StreamPlan } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf } from '../testing/builders.ts';
import { type LoudnessMeasured, loudnessKey } from './loudness.ts';
import { modelFromProbe } from './model.ts';
import { RenderError, renderArgs } from './render.ts';

const probe = probeOf([
  { type: 'video', codec: 'hevc', default: true },
  { type: 'audio', codec: 'eac3', language: 'eng', channels: 6, default: true },
]);

/** The film with a normalized stereo aac copy of its audio after the original. */
function withNormalizedCopy(change: Partial<StreamPlan> = {}): BuildModel {
  const model = modelFromProbe(probe);
  const audio = model.streams[1] as StreamPlan;
  audio.default = false;
  const copy: StreamPlan = {
    ...audio,
    mode: 'convert',
    codec: 'aac',
    encoder: 'aac',
    bitrateKbps: 160,
    channels: 2,
    title: 'Normalized',
    default: true,
    order: 2,
    loudness: { integrated: -16, truePeak: -2, range: 11 },
    ...change,
  };
  model.streams.push(copy);
  return model;
}

const measured: LoudnessMeasured = {
  integrated: -27.61,
  truePeak: -4.47,
  range: 18.06,
  threshold: -38.2,
  offset: 0.58,
};

const render = (model: BuildModel, loudness?: Map<string, LoudnessMeasured | null>) =>
  renderArgs({
    model,
    input: '/lib/Film.mkv',
    output: '/tc/j1/out.mkv',
    ...(loudness ? { loudness } : {}),
  });

/** The args that encode output stream `i`. */
function streamCodec(args: string[], i: number): string[] {
  const at = args.indexOf(`-c:${i}`);
  return args.slice(at, args.indexOf(`-metadata:s:${i}`, at));
}

describe('renderArgs with loudness normalization', () => {
  it('filters the normalized copy with what the measure pass found', () => {
    const model = withNormalizedCopy();
    const copy = model.streams[2] as StreamPlan;
    const args = render(model, new Map([[loudnessKey(copy), measured]]));
    expect(streamCodec(args, 2)).toEqual([
      '-c:2',
      'aac',
      '-b:2',
      '160k',
      '-ac:2',
      '2',
      '-filter:2',
      'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11:measured_I=-27.61' +
        ':measured_TP=-4.47:measured_LRA=18.06:measured_thresh=-38.2:offset=0.58:linear=true' +
        ',aresample=48000',
    ]);
    // The original track is copied as it is, from the same source stream.
    expect(streamCodec(args, 1)).toEqual(['-c:1', 'copy']);
    expect(args.filter((a) => a === '0:1')).toHaveLength(2);
    expect(args).toContain('title=Normalized');
  });

  it('a track too quiet to measure is normalized in one pass', () => {
    const model = withNormalizedCopy();
    const args = render(model, new Map([[loudnessKey(model.streams[2] as StreamPlan), null]]));
    expect(args).toContain(
      'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,aresample=48000',
    );
  });

  it('a plan before the measure pass shows loudnorm in one pass', () => {
    expect(render(withNormalizedCopy())).toContain(
      'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,aresample=48000',
    );
  });

  it('after the measure pass, a normalized stream without its measurement cannot render', () => {
    expect(() => render(withNormalizedCopy(), new Map())).toThrow(
      new RenderError('audio #1 has no loudness measurement'),
    );
  });

  it('a copied stream cannot be normalized, nor one with targets loudnorm cannot take', () => {
    expect(() => render(withNormalizedCopy({ mode: 'copy', codec: 'eac3' }))).toThrow(
      /audio #1 is copied and cannot be loudness-normalized/,
    );
    expect(() =>
      render(withNormalizedCopy({ loudness: { integrated: 3, truePeak: -2, range: 11 } })),
    ).toThrow(/integrated must be a number from -70 to -5/);
  });

  it('a stream without targets is untouched by a measurement map', () => {
    const model = modelFromProbe(probe);
    expect(render(model, new Map())).toEqual(render(model));
  });
});
