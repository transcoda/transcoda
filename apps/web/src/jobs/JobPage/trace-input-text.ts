// The stepper's words for the tracks a node got (`TraceEntry.input.tracks`).
import type { TraceTrack } from '@transcoda/shared';
import { languageNameOf } from '../plan-text.ts';
import { codecName } from './codec-words.ts';

const TYPE_WORD: Record<TraceTrack['type'], string> = {
  video: 'Video',
  audio: 'Audio',
  subtitle: 'Subtitle',
  attachment: 'Attachment',
  data: 'Data track',
};

/** Subtitle and picture codecs by the names people know (the rest as the steps list names them). */
const MORE_NAMES: Record<string, string> = {
  subrip: 'SRT',
  ass: 'ASS',
  ssa: 'SSA',
  webvtt: 'WebVTT',
  mov_text: 'MP4 text',
  hdmv_pgs_subtitle: 'PGS',
  dvd_subtitle: 'VobSub',
  dvb_subtitle: 'DVB',
  mjpeg: 'JPEG',
  png: 'PNG',
};

/**
 * One line per track, in the order the node got them: "Audio 2 · AAC · Japanese · default". Each
 * is numbered among its type as listed; a track from a subtitle file names the file instead.
 * `key` tells two tracks that read the same apart.
 */
export function trackLines(tracks: readonly TraceTrack[]): { key: string; text: string }[] {
  const seen = new Map<TraceTrack['type'], number>();
  return tracks.map((t) => {
    const n = (seen.get(t.type) ?? 0) + 1;
    seen.set(t.type, n);
    const text = [
      t.file === undefined ? `${TYPE_WORD[t.type]} ${n}` : `${TYPE_WORD[t.type]} from ${t.file}`,
      MORE_NAMES[t.codec] ?? codecName(t.codec),
      t.language === null ? null : languageNameOf(t.language),
      t.default ? 'default' : null,
      t.forced ? 'forced' : null,
    ]
      .filter((p): p is string => p !== null)
      .join(' · ');
    return { key: `${t.type}-${n}`, text };
  });
}

/** "1 more track the trace left out", "3 more settings the trace left out". */
export function cutText(n: number, one: string, many: string): string {
  return `${n} more ${n === 1 ? one : many} the trace left out`;
}
