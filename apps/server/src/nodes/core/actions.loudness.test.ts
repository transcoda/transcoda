import type { ProbeResult } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { kept, streamsOf } from '../../engine/model/model.ts';
import { capsOf, probeOf } from '../../engine/testing/builders.ts';
import { encodeAudio } from './actions.ts';
import { LOUDNESS_DEFAULTS } from './loudness.ts';
import { NodeHookError } from './stream-rules.ts';
import { build, buildCtx, indices } from './testing.ts';

const film = probeOf([
  { type: 'video', codec: 'h264', profile: 'High', level: 40, bitDepth: 8 },
  { type: 'audio', codec: 'eac3', channels: 6, language: 'eng', default: true, title: 'Surround' },
  { type: 'audio', codec: 'aac', channels: 2, language: 'deu' },
  { type: 'subtitle', language: 'eng' },
]);

/** A build context whose ffmpeg has the loudnorm filter (or not). */
function ctxOf(probe: ProbeResult, loudnorm = true) {
  return {
    ...buildCtx(probe),
    capabilities: capsOf(['aac', 'ac3'], [], loudnorm ? ['pan', 'loudnorm'] : ['pan']),
  };
}

const TARGET = {
  integrated: LOUDNESS_DEFAULTS.integrated,
  truePeak: LOUDNESS_DEFAULTS.truePeak,
  range: LOUDNESS_DEFAULTS.range,
};

describe('core:encode-audio loudness normalization', () => {
  it('is off by default: nothing is added', async () => {
    const ctx = ctxOf(film);
    const result = await build(encodeAudio, ctx, {});
    expect(result.model.streams).toEqual(ctx.model.streams);
    expect(result.reason).toBe('audio copied');
  });

  it('adds a normalized stereo copy of the default track right after it, as the default', async () => {
    const result = await build(encodeAudio, ctxOf(film), { normalizeLoudness: true });
    const audio = streamsOf(result.model, 'audio');
    expect(audio.map((s) => [s.sourceIndex, s.codec, s.mode, s.default])).toEqual([
      [1, 'eac3', 'copy', false],
      [1, 'aac', 'convert', true],
      [2, 'aac', 'copy', false],
    ]);
    expect(audio[1]).toMatchObject({
      encoder: 'aac',
      bitrateKbps: 160,
      channels: 2,
      language: 'eng',
      title: 'Normalized',
      forced: false,
      dispositions: [],
      loudness: TARGET,
    });
    // The original keeps its own title and plays as it did, only without the default flag.
    expect(audio[0]?.title).toBe('Surround');
    expect(audio[0]?.loudness).toBeUndefined();
    expect(indices(kept(result.model))).toEqual([0, 1, 1, 2, 3]);
    expect(result.reason).toBe(
      'audio #1 eac3 6ch: added default aac 160 kb/s 2ch copy normalized to -16 LUFS',
    );
  });

  it('takes its targets, title and default flag from the settings', async () => {
    const result = await build(encodeAudio, ctxOf(film), {
      normalizeLoudness: true,
      loudnessTarget: -23,
      truePeak: -1,
      loudnessRange: 7,
      normalizedTitle: '  Night mode ',
      normalizedDefault: false,
      codec: 'ac3',
      bitrateKbps: 192,
    });
    const audio = streamsOf(result.model, 'audio');
    expect(audio.map((s) => s.default)).toEqual([true, false, false]);
    expect(audio[1]).toMatchObject({
      codec: 'ac3',
      bitrateKbps: 192,
      title: 'Night mode',
      loudness: { integrated: -23, truePeak: -1, range: 7 },
    });
    expect(result.reason).toBe(
      'audio #1 eac3 6ch: added ac3 192 kb/s 2ch copy normalized to -23 LUFS',
    );
  });

  it('an empty title writes none', async () => {
    const result = await build(encodeAudio, ctxOf(film), {
      normalizeLoudness: true,
      normalizedTitle: ' ',
    });
    expect(streamsOf(result.model, 'audio')[1]?.title).toBeNull();
  });

  it('never normalizes a track in place: re-encoded tracks keep their loudness', async () => {
    const result = await build(encodeAudio, ctxOf(film), {
      normalizeLoudness: true,
      mode: 'reencode',
    });
    const audio = streamsOf(result.model, 'audio');
    expect(audio.map((s) => [s.sourceIndex, s.mode, s.loudness !== undefined])).toEqual([
      [1, 'convert', false],
      [1, 'convert', true],
      [2, 'convert', false],
    ]);
  });

  it('with a target the default cannot play, the normalized copy is the one added', async () => {
    const result = await build(encodeAudio, ctxOf(film), {
      normalizeLoudness: true,
      normalizedDefault: false,
      targets: ['chrome'],
    });
    const audio = streamsOf(result.model, 'audio');
    // One added track, not two: the normalized copy plays on Chrome and takes the default.
    expect(audio.map((s) => [s.sourceIndex, s.codec, s.default])).toEqual([
      [1, 'eac3', false],
      [1, 'aac', true],
      [2, 'aac', false],
    ]);
    expect(audio[1]?.loudness).toEqual(TARGET);
    expect(result.reason).toMatch(
      /^audio #1 eac3 6ch: the normalized copy is the default for chrome; audio #1 eac3 6ch: added default aac 160 kb\/s 2ch copy normalized to -16 LUFS; warning: /,
    );
  });

  it("whenUnsupported 'fail' still fails on a default track the targets cannot play", async () => {
    await expect(
      build(encodeAudio, ctxOf(film), {
        normalizeLoudness: true,
        whenUnsupported: 'fail',
        targets: ['chrome'],
      }),
    ).rejects.toThrow(/target unsupported/);
  });

  it('a file without audio has nothing to normalize', async () => {
    const silent = probeOf([{ type: 'video', codec: 'h264' }]);
    const result = await build(encodeAudio, ctxOf(silent), { normalizeLoudness: true });
    expect(streamsOf(result.model, 'audio')).toEqual([]);
    expect(result.reason).toBe('no audio track to normalize');
  });

  it('fails when ffmpeg has no loudnorm filter', async () => {
    const run = build(encodeAudio, ctxOf(film, false), { normalizeLoudness: true });
    await expect(run).rejects.toThrow(NodeHookError);
    await expect(run).rejects.toThrow('ffmpeg has no loudnorm filter');
  });

  it('refuses targets outside the ranges', () => {
    for (const settings of [
      { loudnessTarget: -5 },
      { loudnessTarget: -16.5 },
      { truePeak: 1 },
      { loudnessRange: 0 },
      { loudnessRange: 21 },
    ]) {
      expect(() => encodeAudio.settings.parse({ normalizeLoudness: true, ...settings })).toThrow();
    }
  });
});
