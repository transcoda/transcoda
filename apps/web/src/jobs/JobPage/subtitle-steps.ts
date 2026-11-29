// The subtitle file nodes' step sentences on the job page: Embed subtitle files (files read next
// to the video) and Extract subtitles to files (tracks written next to it).
import type { JsonValue, TraceChanges } from '@transcoda/shared';
import type { Decision } from '../../editor/trace/trace-overlay.ts';

type Words = { sentence: string; notes?: { text: string }[] };

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const str = (v: JsonValue | undefined): string | null => (typeof v === 'string' ? v : null);
const strings = (v: JsonValue | undefined): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;

/** "A", "A and B", "A, B and C". */
function listAnd(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export function embedSubtitles(d: Decision, c: TraceChanges, _ctx: unknown, past: boolean): Words {
  const files = c.added
    .filter((s) => s.type === 'subtitle')
    .map((s) => s.file ?? `subtitle #${s.index}`);
  const skipped = Array.isArray(d.findings.skipped) ? d.findings.skipped : [];
  const notes = skipped.flatMap((k) => {
    if (typeof k !== 'object' || k === null || Array.isArray(k)) return [];
    const file = str(k.file);
    const reason = str(k.reason);
    return file && reason ? [{ text: `${file} wasn't embedded: ${reason}` }] : [];
  });
  if (files.length > 0)
    return { sentence: `${past ? 'Embedded' : 'Embeds'} ${listAnd(files)}`, notes };
  return {
    sentence:
      notes.length > 0
        ? `None of the subtitle files next to the video ${past ? 'could' : 'can'} be embedded`
        : 'There are no subtitle files next to the video',
    notes,
  };
}

export function extractSubtitles(
  d: Decision,
  c: TraceChanges,
  _ctx: unknown,
  past: boolean,
): Words {
  const files = strings(d.findings.written) ?? [];
  const skipped = Array.isArray(d.findings.skipped) ? d.findings.skipped : [];
  const notes = skipped.flatMap((k) => {
    if (typeof k !== 'object' || k === null || Array.isArray(k)) return [];
    const track = str(k.track);
    const reason = str(k.reason);
    return track && reason ? [{ text: `${capital(track)} wasn't written: ${reason}` }] : [];
  });
  if (files.length === 0) {
    return { sentence: 'No subtitle track is written to a file', notes };
  }
  const removed = c.dropped.some((s) => s.type === 'subtitle');
  const verb = past ? 'Wrote' : 'Writes';
  const tail = removed ? `, and ${past ? 'removed' : 'removes'} the tracks from the file` : '';
  return { sentence: `${verb} ${listAnd(files)} next to the video${tail}`, notes };
}
