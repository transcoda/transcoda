import {
  type BuildContext,
  type BuildModel,
  corePluginContext,
  type ProbeResult,
  type StreamPlan,
} from '@transcoda/sdk';
import type { ProbeStream } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { diffFromProbe, modelFromProbe } from '../../engine/model/model.ts';
import { capsOf, fileOf, probeOf } from '../../engine/testing/builders.ts';
import { nodeAvailability } from '../availability.ts';
import type { CoreTools, DolbyVisionLayerResult } from '../core-tools.ts';
import { FIXTURE_CAPABILITIES } from '../web-fixture.ts';
import { encodeVideo } from './actions.ts';
import { dolbyVision } from './dolby-vision.ts';

const P7 = {
  profile: 7,
  level: 6,
  compatibilityId: 6,
  rpu: true,
  enhancementLayer: true,
  baseLayer: true,
};

const dvVideo = (over: Partial<ProbeStream> = {}): Partial<ProbeStream> => ({
  type: 'video',
  codec: 'hevc',
  hdr: 'dolby-vision',
  frameRate: 24000 / 1001,
  dolbyVision: P7,
  ...over,
});

const film = probeOf([
  dvVideo(),
  { type: 'audio', codec: 'truehd', language: 'eng', default: true },
]);

/** Core tools whose layer reading answers `layer`, counting the streams it was asked about. */
function tools(layer: DolbyVisionLayerResult): CoreTools & { asked: number[] } {
  const asked: number[] = [];
  return {
    asked,
    checkSource: async () => ({ kind: 'ok', warnings: [] }),
    alreadyProcessed: async () => ({ processed: false, reason: '', findings: {} }),
    detectCrop: async () => ({ kind: 'none' }),
    detectDolbyVisionLayer: async (index) => {
      asked.push(index);
      return layer;
    },
  };
}

function ctx(
  probe: ProbeResult,
  core: CoreTools | undefined,
  model: BuildModel = modelFromProbe(probe),
): BuildContext {
  const base: BuildContext = {
    probe,
    file: fileOf('/lib/Harbor Lights (2031).mkv', probe.sizeBytes),
    data: {},
    capabilities: capsOf(['libx265']),
    log: () => {},
    plugin: corePluginContext(),
    model,
  };
  return (core ? { ...base, core } : base) as BuildContext;
}

async function build(c: BuildContext, raw: Record<string, unknown> = {}) {
  if (!dolbyVision.build) throw new Error('no build');
  return dolbyVision.build(c, dolbyVision.settings.parse(raw));
}

const videoOf = (m: BuildModel) => m.streams[0] as StreamPlan;

describe('core:dolby-vision', () => {
  it('has the agreed settings defaults and metadata', () => {
    expect(dolbyVision.settings.parse({})).toEqual({ fullEnhancementLayer: 'skip' });
    expect(dolbyVision).toMatchObject({
      type: 'core:dolby-vision',
      version: 1,
      kind: 'action',
      icon: 'sun',
      title: 'Convert Dolby Vision',
    });
  });

  it('converts profile 7 with a minimal enhancement layer to 8.1', async () => {
    const core = tools({ kind: 'mel' });
    const r = await build(ctx(film, core));
    expect(core.asked).toEqual([0]);
    expect(videoOf(r.model).dolbyVision).toEqual({ from: 7, to: '8.1', enhancementLayer: 'mel' });
    // Still a copy: only the metadata is rewritten.
    expect(videoOf(r.model).mode).toBe('copy');
    expect(r.reason).toBe(
      'convert video #0 from Dolby Vision profile 7 to 8.1, dropping its minimal enhancement layer',
    );
    expect(r.findings).toEqual({
      converted: [{ track: 'video #0', enhancementLayer: 'mel' }],
      skipped: [],
    });
    expect(diffFromProbe(r.model, film)).toEqual([
      'video #0: Dolby Vision profile 7 → 8.1 (minimal enhancement layer dropped)',
    ]);
  });

  it('skips a full enhancement layer by default and says how to convert it anyway', async () => {
    const c = ctx(film, tools({ kind: 'fel' }));
    const r = await build(c);
    expect(r.model).toBe(c.model);
    expect(r.reason).toBe(
      'nothing to convert; skipped video #0: it has a full enhancement layer (FEL), whose picture detail profile 8.1 cannot hold; set "Full enhancement layer" to Drop to convert it anyway',
    );
  });

  it('drops a full enhancement layer when asked to, and says the detail is lost', async () => {
    const r = await build(ctx(film, tools({ kind: 'fel' })), { fullEnhancementLayer: 'drop' });
    expect(videoOf(r.model).dolbyVision).toEqual({ from: 7, to: '8.1', enhancementLayer: 'fel' });
    expect(r.reason).toBe(
      'convert video #0 from Dolby Vision profile 7 to 8.1, dropping its full enhancement layer (its picture detail is lost)',
    );
  });

  it('leaves other profiles alone, and says why profile 5 is not converted', async () => {
    const cases: [Partial<ProbeStream>, string][] = [
      [{ hdr: 'hdr10', dolbyVision: undefined }, 'not Dolby Vision'],
      [
        { dolbyVision: { ...P7, profile: 8, enhancementLayer: false } },
        'already Dolby Vision profile 8',
      ],
      [
        { dolbyVision: { ...P7, profile: 5, compatibilityId: 0, enhancementLayer: false } },
        'Dolby Vision profile 5 has no HDR10 picture to keep: making it profile 8.1 needs a new encode of the picture, which this node does not do',
      ],
      [{ dolbyVision: { ...P7, profile: 4 } }, 'Dolby Vision profile 4 is not converted'],
      [
        { dolbyVision: { ...P7, enhancementLayer: false } },
        'its enhancement layer or metadata is in another track; only single-track profile 7 is converted',
      ],
      [{ frameRate: null }, 'its frame rate is unknown'],
    ];
    for (const [over, why] of cases) {
      const probe = probeOf([dvVideo(over)]);
      const core = tools({ kind: 'mel' });
      const r = await build(ctx(probe, core));
      expect(r.reason).toBe(`nothing to convert; skipped video #0: ${why}`);
      expect(core.asked).toEqual([]);
    }
  });

  it('does not convert a video an earlier step encodes', async () => {
    const model = modelFromProbe(film);
    Object.assign(videoOf(model), { mode: 'convert', encoder: 'libx265' });
    const r = await build(ctx(film, tools({ kind: 'mel' }), model));
    expect(r.reason).toBe(
      'nothing to convert; skipped video #0: an earlier step encodes it, and an encode does not keep Dolby Vision',
    );
  });

  it('a later Encode video that encodes the video ends the conversion, and says so', async () => {
    const converted = await build(ctx(film, tools({ kind: 'mel' })));
    if (!encodeVideo.build) throw new Error('no build');
    const encoded = await encodeVideo.build(
      ctx(film, tools({ kind: 'mel' }), converted.model),
      encodeVideo.settings.parse({ skipIf: 'never' }),
    );
    expect(videoOf(encoded.model).dolbyVision).toBeUndefined();
    expect(encoded.reason).toContain(
      'the Dolby Vision conversion is dropped: an encode does not keep Dolby Vision',
    );
    const copied = await encodeVideo.build(
      ctx(film, tools({ kind: 'mel' }), converted.model),
      encodeVideo.settings.parse({}),
    );
    expect(videoOf(copied.model).dolbyVision).toEqual({
      from: 7,
      to: '8.1',
      enhancementLayer: 'mel',
    });
  });

  it('skips when the layers cannot be read, with the reason', async () => {
    const err = await build(
      ctx(film, tools({ kind: 'error', message: 'ffmpeg could not read a sample: x' })),
    );
    expect(err.reason).toBe(
      'nothing to convert; skipped video #0: could not tell which enhancement layer it has: ffmpeg could not read a sample: x',
    );
    const none = await build(ctx(film, tools({ kind: 'none' })));
    expect(none.reason).toBe(
      'nothing to convert; skipped video #0: dovi_tool found no profile 7 metadata in it',
    );
    const estimate = await build(ctx(film, undefined));
    expect(estimate.reason).toBe(
      'nothing to convert; skipped video #0: its enhancement layer cannot be read here',
    );
  });

  it('is unavailable without dovi_tool and mkvmerge, naming what is missing', () => {
    const entry = { def: dolbyVision, source: { kind: 'core' } as const };
    const env = { outputRoots: [] };
    const { dolbyVision: _tools, ...caps } = FIXTURE_CAPABILITIES;
    expect(nodeAvailability(entry, caps, env)).toEqual({
      available: false,
      reason: 'needs dovi_tool and mkvmerge',
    });
    expect(
      nodeAvailability(
        entry,
        { ...caps, dolbyVision: { available: false, error: 'dovi_tool not found at dovi_tool' } },
        env,
      ),
    ).toEqual({
      available: false,
      reason: 'needs dovi_tool and mkvmerge: dovi_tool not found at dovi_tool',
    });
    const ok = {
      available: true as const,
      doviTool: { path: 'dovi_tool', version: '2.3.4' },
      mkvmerge: { path: 'mkvmerge', version: '74.0.0' },
    };
    expect(nodeAvailability(entry, { ...caps, dolbyVision: ok }, env)).toEqual({ available: true });
  });
});
