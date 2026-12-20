// Convert Dolby Vision: plans a copied Dolby Vision profile 7 video as profile 8.1
// (`StreamPlan.dolbyVision`), which plays on far more devices: the HDR10 base layer with the
// Dolby Vision metadata, without the enhancement layer. The engine converts it with dovi_tool
// before the encode (docs/dev/engine.md, "Dolby Vision profile conversion").
//
// Profile 5 is left alone: its picture is in Dolby's own IPT colour space with no HDR10 base
// layer, so a profile 8.1 file needs a new encode of the picture, and dovi_tool rewrites metadata
// only (its profile 5 mode keeps the IPT picture, which plays with wrong colours without Dolby
// Vision).
import type { DolbyVisionConversion, StreamPlan } from '@transcoda/sdk';
import { defineNode } from '@transcoda/sdk';
import { isPicture, type ProbeStream } from '@transcoda/shared';
import { z } from 'zod';
import { isExtraStream } from '../../engine/model/model.ts';
import { DOLBY_VISION_TYPE } from '../availability.ts';
import type { CoreTools } from '../core-tools.ts';
import { filePort } from './common.ts';
import { copyModel } from './stream-rules.ts';

const LAYER_NAMES: Record<DolbyVisionConversion['enhancementLayer'], string> = {
  mel: 'minimal enhancement layer',
  fel: 'full enhancement layer',
};

/** Why a source stream is not converted, before its layers are read; null when it may be. */
function notConvertible(
  plan: StreamPlan,
  source: Pick<ProbeStream, 'codec' | 'frameRate' | 'dolbyVision'>,
): string | null {
  const dv = source.dolbyVision;
  if (dv === undefined) return 'not Dolby Vision';
  if (dv.profile === 8) return 'already Dolby Vision profile 8';
  if (dv.profile === 5) {
    return 'Dolby Vision profile 5 has no HDR10 picture to keep: making it profile 8.1 needs a new encode of the picture, which this node does not do';
  }
  if (dv.profile !== 7) return `Dolby Vision profile ${dv.profile} is not converted`;
  if (source.codec !== 'hevc') return `a ${source.codec} stream, not HEVC`;
  if (plan.dolbyVision !== undefined) return 'already converted by an earlier step';
  if (plan.mode !== 'copy') {
    return 'an earlier step encodes it, and an encode does not keep Dolby Vision';
  }
  if (!dv.rpu || !dv.enhancementLayer || !dv.baseLayer) {
    return 'its enhancement layer or metadata is in another track; only single-track profile 7 is converted';
  }
  if (source.frameRate === null) return 'its frame rate is unknown';
  return null;
}

export const dolbyVision = defineNode({
  type: DOLBY_VISION_TYPE,
  version: 1,
  kind: 'action',
  inputs: [filePort],
  outputs: [filePort],
  title: 'Convert Dolby Vision',
  description:
    'Converts Dolby Vision profile 7 (UHD Blu-ray) to profile 8.1, which far more TVs and players can show. The HDR10 picture stays as it is and players without Dolby Vision show it as HDR10.',
  icon: 'sun',
  settings: z.object({
    fullEnhancementLayer: z.enum(['skip', 'drop']).default('skip').meta({
      description: 'Full enhancement layer (FEL)',
      help: 'Some profile 7 files carry a full enhancement layer with extra picture detail, which profile 8.1 cannot hold. Skip leaves such files as they are; Drop converts them anyway and the extra detail is lost for good.',
    }),
  }),
  async build(ctx, s) {
    const model = copyModel(ctx.model);
    const core = (ctx as { core?: CoreTools }).core;
    const converted: {
      track: string;
      enhancementLayer: DolbyVisionConversion['enhancementLayer'];
    }[] = [];
    const skipped: { track: string; reason: string }[] = [];
    const videos = model.streams.filter((p) => p.keep && p.type === 'video' && !isExtraStream(p));
    for (const plan of videos) {
      const source = ctx.probe.streams.find((p) => p.index === plan.sourceIndex);
      if (source === undefined || isPicture(source, ctx.probe.streams)) continue;
      const track = `video #${plan.sourceIndex}`;
      const skip = (reason: string) => skipped.push({ track, reason });
      const why = notConvertible(plan, source);
      if (why !== null) {
        skip(why);
        continue;
      }
      if (core?.detectDolbyVisionLayer === undefined) {
        skip('its enhancement layer cannot be read here');
        continue;
      }
      const layer = await core.detectDolbyVisionLayer(plan.sourceIndex);
      if (layer.kind === 'error') {
        skip(`could not tell which enhancement layer it has: ${layer.message}`);
        continue;
      }
      if (layer.kind === 'none') {
        skip('dovi_tool found no profile 7 metadata in it');
        continue;
      }
      if (layer.kind === 'fel' && s.fullEnhancementLayer === 'skip') {
        skip(
          'it has a full enhancement layer (FEL), whose picture detail profile 8.1 cannot hold; set "Full enhancement layer" to Drop to convert it anyway',
        );
        continue;
      }
      plan.dolbyVision = { from: 7, to: '8.1', enhancementLayer: layer.kind };
      converted.push({ track, enhancementLayer: layer.kind });
    }
    const done = converted.map(
      (c) =>
        `convert ${c.track} from Dolby Vision profile 7 to 8.1, dropping its ${LAYER_NAMES[c.enhancementLayer]}${c.enhancementLayer === 'fel' ? ' (its picture detail is lost)' : ''}`,
    );
    const pieces = [
      ...(done.length > 0 ? done : ['nothing to convert']),
      ...skipped.map((k) => `skipped ${k.track}: ${k.reason}`),
    ];
    return {
      model: converted.length > 0 ? model : ctx.model,
      reason: pieces.join('; '),
      findings: { converted, skipped },
    };
  },
});
