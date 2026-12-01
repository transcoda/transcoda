// The four examples the hero plays, one after the other: each is a recorded run (replay.json,
// recorded by scripts/site-replay/record.ts) plus what the site says about its files.
//
// The sizes are illustrative. The recorded clips are a few seconds of test picture; the site shows
// them as full films and episodes. Only Save space swaps display values into the trace
// (`Demo.shown`, see `illustrate` in replay.ts); the other examples' traces are shown as recorded.
import { fmtBytes } from '../lib/bytes.ts';
import recorded from './replay.json';
import type { Demo, Recorded } from './replay.ts';

export interface Example {
  /** The id record.ts gives the example's run. */
  id: string;
  /** The tab's label, and the meter's. */
  name: string;
  /** What the meter counts, after the figure ("GB saved"). */
  unit: string;
  /** Decimals of the meter's figure. */
  decimals: number;
  run: Recorded;
  /** What the site says about each file, in the order the jobs were recorded. */
  demos: readonly Demo[];
}

interface RecordedFile {
  /** The libraries the examples' Library inputs name (scripts/site-replay/library-input.ts). */
  libraries: { id: string; name: string }[];
  examples: ({ id: string } & Recorded)[];
}

const RUNS = (recorded as unknown as RecordedFile).examples;

/** The libraries the examples start from, for their Library input cards (the site has no server). */
export const LIBRARIES = (recorded as unknown as RecordedFile).libraries;

function runOf(id: string): Recorded {
  const run = RUNS.find((r) => r.id === id);
  if (!run) throw new Error('replay.json lacks an example the site plays');
  return { graph: run.graph, jobs: run.jobs };
}

/** The log's step lines: the step's name padded to a column, then what it did. */
const step = (name: string, text: string) => `  ${name.padEnd(11)}${text}`;
const sizes = (codec: string, height: number, bytes: number) =>
  `${codec} · ${height}p · ${fmtBytes(bytes)}`;

const GB = 1e9;

export const SAVE_SPACE: readonly Demo[] = [
  {
    file: 'Night of the Living Dead (1968).mkv',
    about: sizes('H.264', 2160, 21.4 * GB),
    shown: { height: 2160, bitrateKbps: 29_700, savedPercent: 58 },
    says: { gate: step('render', `encoded and verified · ${fmtBytes(8.9 * GB)}`) },
    end: 'replaced · 58% smaller · original in recycle folder',
    tone: 'good',
    counts: 12.5,
  },
  {
    file: 'Flash Gordon (1954) S01E01.mkv',
    about: sizes('HEVC', 1080, 2.1 * GB),
    shown: { height: 1080, bitrateKbps: 10_800 },
    end: 'already HEVC · left alone',
    tone: 'keep',
    counts: 0,
  },
  {
    file: 'His Girl Friday (1940).mkv',
    about: sizes('H.264', 1080, 3.2 * GB),
    shown: { height: 1080, bitrateKbps: 4_600, savedPercent: 8 },
    says: { gate: step('render', `encoded and verified · ${fmtBytes(2.95 * GB)}`) },
    end: 'only 8% smaller · original kept',
    tone: 'keep',
    counts: 0,
  },
];

const TIDY_TRACKS: readonly Demo[] = [
  {
    file: 'The General (1926).mkv',
    about: `6 audio · 5 subtitles · ${fmtBytes(18.6 * GB)}`,
    says: {
      languages: step('languages', 'removed 4 audio, 4 subtitles'),
      duplicates: step('duplicates', 'removed a second English track'),
    },
    end: 'replaced · 9 tracks removed · English is the default',
    tone: 'good',
    counts: 9,
  },
  {
    file: 'Detour (1945).mkv',
    about: `2 audio · 1 subtitle · ${fmtBytes(4.2 * GB)}`,
    says: { duplicates: step('duplicates', 'removed a second English track') },
    end: 'replaced · 1 track removed',
    tone: 'good',
    counts: 1,
  },
  {
    file: 'Nosferatu (1922).mkv',
    about: `1 audio · 1 subtitle · ${fmtBytes(2.6 * GB)}`,
    end: 'already tidy · left alone',
    tone: 'keep',
    counts: 0,
  },
];

const EMBED_SUBTITLES: readonly Demo[] = [
  {
    file: 'Plan 9 from Outer Space (1957).mkv',
    about: '2 subtitle files next to it',
    says: { embed: step('embed', 'en.srt, en.forced.srt') },
    end: 'replaced · 2 subtitles embedded · files in recycle folder',
    tone: 'good',
    counts: 2,
  },
  {
    file: 'Charade (1963).mkv',
    about: 'no subtitle files next to it',
    end: 'nothing to embed · left alone',
    tone: 'keep',
    counts: 0,
  },
  {
    file: 'The Lost World (1925).mkv',
    about: '3 subtitle files next to it',
    says: { embed: step('embed', 'de.srt, en.srt, fr.srt') },
    end: 'replaced · 3 subtitles embedded · files in recycle folder',
    tone: 'good',
    counts: 3,
  },
];

const CHECK_FOR_DAMAGE: readonly Demo[] = [
  {
    file: 'Flash Gordon (1954) S01E02.mkv',
    about: sizes('H.264', 1080, 1.9 * GB),
    says: { check: step('check', 'reads clean') },
    end: 'healthy · left alone',
    tone: 'keep',
    counts: 0,
  },
  {
    file: 'Flash Gordon (1954) S01E03.mkv',
    about: sizes('H.264', 1080, 1.8 * GB),
    says: { check: step('check', 'audio #1: invalid bitstream id') },
    end: 'damaged · webhook sent · original kept',
    tone: 'bad',
    counts: 1,
  },
  {
    file: 'Flash Gordon (1954) S01E04.mkv',
    about: sizes('H.264', 1080, 1.9 * GB),
    says: { check: step('check', 'reads clean') },
    end: 'healthy · left alone',
    tone: 'keep',
    counts: 0,
  },
];

/** The examples in the order the hero plays them. */
export const EXAMPLES: readonly Example[] = [
  {
    id: 'save-space',
    name: 'Save space',
    unit: 'GB saved',
    decimals: 1,
    run: runOf('save-space'),
    demos: SAVE_SPACE,
  },
  {
    id: 'tidy-tracks',
    name: 'Tidy tracks',
    unit: 'tracks removed',
    decimals: 0,
    run: runOf('tidy-tracks'),
    demos: TIDY_TRACKS,
  },
  {
    id: 'embed-subtitles',
    name: 'Embed subtitles',
    unit: 'subtitles embedded',
    decimals: 0,
    run: runOf('embed-subtitles'),
    demos: EMBED_SUBTITLES,
  },
  {
    id: 'check-for-damage',
    name: 'Check for damage',
    unit: 'damaged files found',
    decimals: 0,
    run: runOf('check-for-damage'),
    demos: CHECK_FOR_DAMAGE,
  },
];
