// Convert Dolby Vision's step sentence on the job page: which videos go from profile 7 to 8.1,
// that a full enhancement layer's detail is lost, and why a video was left as it is.
import type { JsonValue, TraceChanges } from '@transcoda/shared';
import type { Decision } from '../../editor/trace/trace-overlay.ts';
import { listAnd } from './subtitle-steps.ts';

type Words = { sentence: string; notes?: { text: string }[] };

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const str = (v: JsonValue | undefined): string | null => (typeof v === 'string' ? v : null);

/** The objects of a findings list (`converted`, `skipped`); anything else is left out. */
function records(v: JsonValue | undefined): Record<string, JsonValue>[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (x): x is Record<string, JsonValue> => typeof x === 'object' && x !== null && !Array.isArray(x),
  );
}

export function dolbyVisionStep(
  d: Decision,
  _c: TraceChanges,
  _ctx: unknown,
  past: boolean,
): Words {
  const converted = records(d.findings.converted).flatMap((k) => {
    const track = str(k.track);
    return track ? [{ track, full: k.enhancementLayer === 'fel' }] : [];
  });
  const notes = [
    ...converted
      .filter((k) => k.full)
      .map((k) => ({
        text: `${capital(k.track)}'s full enhancement layer ${past ? 'was' : 'is'} dropped: its extra picture detail is lost`,
      })),
    ...records(d.findings.skipped).flatMap((k) => {
      const track = str(k.track);
      const reason = str(k.reason);
      return track && reason ? [{ text: `${capital(track)} wasn't converted: ${reason}` }] : [];
    }),
  ];
  if (converted.length === 0) {
    return { sentence: `No video ${past ? 'was' : 'is'} converted`, notes };
  }
  const tracks = listAnd(converted.map((k) => k.track));
  const verb = past ? 'Converted' : 'Converts';
  return { sentence: `${verb} ${tracks} from Dolby Vision profile 7 to 8.1`, notes };
}
