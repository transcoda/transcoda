import { describe, expect, it } from 'vitest';
import { modelFromProbe, writesOnlySidecars } from '../model/model.ts';
import { probeOf } from '../testing/builders.ts';
import { replanFor } from './plan.ts';

describe('replanFor', () => {
  it("never says a model only writes subtitle files: a size gate's track changes render the video", () => {
    const probe = probeOf([
      { type: 'video', codec: 'hevc', default: true },
      { type: 'subtitle', codec: 'subrip', language: 'eng' },
    ]);
    const tracks = {
      ...modelFromProbe(probe),
      sidecarOutputs: [
        {
          sourceIndex: 1,
          file: 'Example.en.srt',
          codec: 'copy' as const,
          format: 'srt' as const,
          ifExists: 'keep' as const,
          label: { language: 'eng', forced: false, sdh: false, codec: 'subrip' },
        },
      ],
    };
    expect(writesOnlySidecars(tracks, probe)).toBe(true);
    const plan = replanFor(probe, { originalLanguage: null, notes: [] })(tracks);
    expect(plan.sidecarsOnly).toBeUndefined();
  });
});
