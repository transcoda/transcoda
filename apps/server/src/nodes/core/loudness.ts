// Encode audio's loudness-normalized track: its settings and the stereo copy it adds next to the
// default audio track. The engine measures and normalizes it (docs/dev/engine.md, "Loudness
// normalization").
import type { StreamPlan } from '@transcoda/sdk';
import { z } from 'zod';
import { SHOW_WHEN } from './common.ts';

/**
 * The loudness targets. -16 LUFS rather than broadcast's -23: the track is for quiet dialogue on
 * TVs, phones and laptops, the level streaming services and the AES recommend for such playback;
 * at -23 most films would hardly change. A true peak of -2 dBTP leaves the lossy encode room for
 * the peaks it adds (ffmpeg's default; -1 suits only lossless). A range of 11 LU keeps a film's
 * dynamics while bringing whispers and explosions closer together.
 */
export const LOUDNESS_DEFAULTS = { integrated: -16, truePeak: -2, range: 11 } as const;

const onlyWhenOn = { [SHOW_WHEN]: { normalizeLoudness: true } };

/**
 * Encode audio's loudness settings. Off by default, so saved nodes keep doing what they did. Only
 * an added track is normalized, never a track in place: normalizing changes the mix (in dynamic
 * mode it compresses it), so the original track stays for the player to switch back to.
 */
export const loudnessSettings = {
  normalizeLoudness: z
    .boolean()
    .default(false)
    .describe(
      'Add a loudness-normalized track; a stereo copy of the default audio track, measured in a first pass and normalized to the target loudness (EBU R128), next to the original track',
    ),
  loudnessTarget: z
    .number()
    .int()
    .min(-40)
    .max(-10)
    .default(LOUDNESS_DEFAULTS.integrated)
    .meta({
      description:
        'Target loudness (LUFS); -16 suits TVs, phones and laptops, -23 is the broadcast level',
      ...onlyWhenOn,
    }),
  truePeak: z
    .number()
    .int()
    .min(-9)
    .max(0)
    .default(LOUDNESS_DEFAULTS.truePeak)
    .meta({
      description: 'Maximum true peak (dBTP); headroom the lossy encode needs to stay unclipped',
      ...onlyWhenOn,
    }),
  loudnessRange: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(LOUDNESS_DEFAULTS.range)
    .meta({
      description:
        'Loudness range (LU); lower brings quiet dialogue and loud scenes closer together',
      ...onlyWhenOn,
    }),
  normalizedTitle: z
    .string()
    .max(100)
    .default('Normalized')
    .meta({ description: "Normalized track's title", ...onlyWhenOn }),
  normalizedDefault: z
    .boolean()
    .default(true)
    .meta({ description: 'Play the normalized track by default', ...onlyWhenOn }),
};

type LoudnessSettings = {
  loudnessTarget: number;
  truePeak: number;
  loudnessRange: number;
  normalizedTitle: string;
};

/**
 * The normalized copy of `main`, still to be converted to stereo in the node's codec: the source
 * track's language, the title from the settings (none when empty), the default flag when `asDefault`,
 * no forced flag or other dispositions, and the loudness targets.
 */
export function normalizedCopy(
  main: StreamPlan,
  settings: LoudnessSettings,
  asDefault: boolean,
): StreamPlan {
  const title = settings.normalizedTitle.trim();
  return {
    ...main,
    title: title === '' ? null : title,
    default: asDefault,
    forced: false,
    dispositions: [],
    loudness: {
      integrated: settings.loudnessTarget,
      truePeak: settings.truePeak,
      range: settings.loudnessRange,
    },
  };
}
