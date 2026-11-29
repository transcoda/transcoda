// The showcase library behind the README screenshots (scripts/screenshots/take.ts): public-domain
// movies and shows, a week of finished jobs and the probes the Statistics page reads, written
// through the repositories into a stopped throwaway server's database.
//
// The few jobs the screenshots open ran for real on tiny fixture files; their plan, trace and
// command are kept and only restyled to the sizes of a feature film. Every other job is added here,
// with no trace. The files on disk are sparse files of the sizes the database names, so the
// server's catch-up scan finds each one as it was recorded and queues nothing.
//
// Titles are public domain in the US only, as the website's are (docs/dev/testing.md, "README
// screenshots"): films published before 1929, or later ones widely documented as public domain
// (no notice, or no renewal), and only the episodes of a show documented as such. Never a title
// still under copyright, a real person, or a title from the test fixtures.
import {
  closeSync,
  existsSync,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { JobPlan, JobState, JsonValue, StoredJobMedia } from '@transcoda/shared';
import { type Database, openDatabase } from '../src/db/open.ts';
import { upsertFile } from '../src/db/repos/files.ts';
import {
  deleteApproval,
  findApproval,
  findApprovalResume,
  findJob,
  findJobProbe,
  findJobResult,
  insertApproval,
  insertJob,
  insertJobResult,
  type JobResultRow,
  listTrace,
  setJobProbe,
  updateJob,
} from '../src/db/repos/jobs/jobs.ts';
import { insertRun } from '../src/db/repos/runs.ts';
import { findUserByUsername } from '../src/db/repos/users.ts';

/** The server's clock starts here (a Thursday afternoon); the week of history ends just before. */
export const SHOWCASE_NOW = '2026-11-19T15:40:00.000Z';
const NOW = Date.parse(SHOWCASE_NOW);
const HOUR = 3_600_000;

export interface RealJobs {
  replaced: string;
  nothingToDo: string;
  failed: string;
  dryRun: string;
  approval: string;
  qualityGate: string;
  subtitles: string;
}

export interface ShowcaseIds {
  libraries: { movies: string; shows: string };
  workflows: {
    saveSpace: string;
    shows: string;
    approval: string;
    quality: string;
    subtitles: string;
  };
  realJobs: RealJobs;
}

// ---- the library ----

type Codec = 'h264' | 'hevc' | 'mpeg2video' | 'vc1';
type Hdr = 'none' | 'hdr10' | 'dolby-vision';
type Outcome = 'done' | 'kept_original' | 'nothing_to_do' | 'not_yet';

interface Video {
  codec: Codec;
  width: number;
  height: number;
  hdr: Hdr;
  bitDepth: 8 | 10;
}
interface Audio {
  codec: string;
  language: string;
  channels: number;
}

interface Item {
  library: 'movies' | 'shows';
  /** Movie title, or the show's. */
  title: string;
  year: number | null;
  season: number | null;
  episode: number | null;
  folder: string;
  path: string;
  poster: string;
  video: Video;
  audio: Audio[];
  subtitles: string[];
  seconds: number;
  sizeBytes: number;
  outcome: Outcome;
  /** Output size over source size, for an encode. */
  ratio: number;
  /** When its job this week finished; null for none this week. */
  finishedAt: number | null;
}

/**
 * Public-domain titles only, with their running time in minutes. The first five and the last two
 * are the files that really run (take.ts, REAL); the last two were not run this week, so the rest
 * of the library stays as it was.
 */
const MOVIES: [string, number, number][] = [
  ['Night of the Living Dead', 1968, 96],
  ['Charade', 1963, 113],
  ['Carnival of Souls', 1962, 78],
  ['The Last Man on Earth', 1964, 86],
  ['His Girl Friday', 1940, 92],
  ['Nosferatu', 1922, 94],
  ['The General', 1926, 78],
  ['Sherlock Jr.', 1924, 45],
  ['Safety Last!', 1923, 74],
  ['The Gold Rush', 1925, 95],
  ['The Cabinet of Dr. Caligari', 1920, 76],
  ['The Kid', 1921, 68],
  ['The Phantom of the Opera', 1925, 93],
  ['Battleship Potemkin', 1925, 75],
  ['The Lost World', 1925, 93],
  ['Steamboat Bill, Jr.', 1928, 70],
  ['The Passion of Joan of Arc', 1928, 82],
  ['Sunrise', 1927, 94],
  ['The Thief of Bagdad', 1924, 140],
  ['Wings', 1927, 144],
  ['The Jazz Singer', 1927, 88],
  ['My Man Godfrey', 1936, 94],
  ['Nothing Sacred', 1937, 77],
  ['A Star Is Born', 1937, 111],
  ['Meet John Doe', 1941, 122],
  ['Scarlet Street', 1945, 102],
  ['The Stranger', 1946, 95],
  ['Penny Serenade', 1941, 119],
  ['Kansas City Confidential', 1952, 99],
  ['The Hitch-Hiker', 1953, 71],
  ['Reefer Madness', 1936, 66],
  ['Beat the Devil', 1953, 89],
  ['The Little Shop of Horrors', 1960, 72],
  ['Plan 9 from Outer Space', 1957, 79],
  ['House on Haunted Hill', 1959, 75],
  ['McLintock!', 1963, 127],
  ['The Terror', 1963, 79],
  ['Dementia 13', 1963, 75],
  ['Santa Claus Conquers the Martians', 1964, 81],
  ["The Brain That Wouldn't Die", 1962, 82],
  ['Royal Wedding', 1951, 93],
  ['Suddenly', 1954, 77],
  ["Father's Little Dividend", 1951, 82],
  ['Detour', 1945, 68],
  ['The Man with the Golden Arm', 1955, 119],
];

/**
 * Shows, with only episodes documented as public domain: Flash Gordon's one season, and the first
 * season of The Beverly Hillbillies (its copyright was not renewed).
 */
const SHOWS: {
  title: string;
  year: number;
  seasons: number[];
  minutes: number;
  video: Video;
  hevc?: boolean;
}[] = [
  {
    title: 'Flash Gordon',
    year: 1954,
    seasons: [24],
    minutes: 26,
    video: { codec: 'h264', width: 1280, height: 720, hdr: 'none', bitDepth: 8 },
  },
  {
    title: 'The Beverly Hillbillies',
    year: 1962,
    seasons: [22],
    minutes: 25,
    video: { codec: 'hevc', width: 1920, height: 1080, hdr: 'none', bitDepth: 8 },
    hevc: true,
  },
];

const COLOURS = [
  '#2f4858',
  '#33658a',
  '#6b4e71',
  '#3a5a40',
  '#7a4419',
  '#5c374c',
  '#264653',
  '#4a4e69',
];

/** A fixed stream of numbers in [0, 1): the same library on every run. */
function prng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EN_DE = (first: string, second: string): Audio[] => [
  { codec: first, language: 'eng', channels: 6 },
  { codec: second, language: 'deu', channels: 6 },
];
/**
 * By the movie's place in MOVIES: h264-big, compliant, (not a video), two-defaults-h264,
 * no-default-audio, then no-default-sub and two-defaults-h264 again: take.ts's REAL.
 */
const REAL_SHAPES: Record<number, { audio: Audio[]; subtitles: string[] }> = {
  0: { audio: EN_DE('eac3', 'ac3'), subtitles: ['eng'] },
  1: { audio: EN_DE('truehd', 'ac3'), subtitles: ['eng', 'deu'] },
  2: { audio: EN_DE('eac3', 'ac3'), subtitles: ['eng'] },
  3: { audio: EN_DE('truehd', 'ac3'), subtitles: [] },
  4: { audio: EN_DE('eac3', 'ac3'), subtitles: ['eng'] },
  43: { audio: [{ codec: 'eac3', language: 'eng', channels: 6 }], subtitles: ['eng', 'deu'] },
  44: { audio: EN_DE('eac3', 'ac3'), subtitles: [] },
};

const UHD: Video = { codec: 'h264', width: 3840, height: 2160, hdr: 'none', bitDepth: 8 };
const FHD: Video = { codec: 'h264', width: 1920, height: 1080, hdr: 'none', bitDepth: 8 };

/** The movies' spread: what each is now and what happened to it this week. */
function movieItems(media: string): Item[] {
  const rnd = prng(19);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)] as T;
  return MOVIES.map(([title, year, minutes], i) => {
    const name = `${title} (${year})`;
    const folder = join(media, 'Movies', name);
    // The five real ones, then: 16 replaced, 4 kept, 5 already HEVC, the rest not run yet.
    let video: Video;
    let outcome: Outcome;
    if (i === 0) [video, outcome] = [UHD, 'done'];
    else if (i === 1) [video, outcome] = [{ ...FHD, codec: 'hevc' }, 'nothing_to_do'];
    else if (i === 2) [video, outcome] = [FHD, 'not_yet'];
    else if (i === 3) [video, outcome] = [FHD, 'not_yet'];
    else if (i === 4) [video, outcome] = [FHD, 'not_yet'];
    else if (i < 21) [video, outcome] = [rnd() < 0.45 ? UHD : FHD, 'done'];
    else if (i < 25) [video, outcome] = [FHD, 'kept_original'];
    else if (i < 30)
      [video, outcome] = [
        rnd() < 0.5 ? { ...UHD, codec: 'hevc', bitDepth: 10 } : { ...FHD, codec: 'hevc' },
        'nothing_to_do',
      ];
    else if (i === 30)
      [video, outcome] = [
        { codec: 'mpeg2video', width: 720, height: 480, hdr: 'none', bitDepth: 8 },
        'not_yet',
      ];
    else if (i === 31) [video, outcome] = [{ ...FHD, codec: 'vc1' }, 'not_yet'];
    else if (i < 34) [video, outcome] = [{ ...FHD, width: 1280, height: 720 }, 'not_yet'];
    else [video, outcome] = [rnd() < 0.3 ? UHD : FHD, 'not_yet'];
    // 1080p at most, but for the replaced job's film, which has a well-known 4K restoration.
    if (i !== 0 && video.height > 1080) video = { ...FHD, codec: video.codec, bitDepth: 8 };
    const seconds = minutes * 60;
    const kbps =
      video.height >= 2160
        ? video.codec === 'hevc'
          ? 15_000 + rnd() * 9_000
          : 14_000 + rnd() * 10_000
        : video.height >= 1080
          ? video.codec === 'hevc'
            ? 5_000 + rnd() * 3_000
            : video.codec === 'vc1'
              ? 18_000
              : 9_000 + rnd() * 9_000
          : video.height >= 720
            ? 4_500 + rnd() * 2_000
            : 5_500;
    const ratio =
      outcome === 'kept_original'
        ? 0.88 + rnd() * 0.08
        : video.height >= 2160
          ? 0.36 + rnd() * 0.2
          : 0.42 + rnd() * 0.2;
    const lang = pick(['eng', 'eng', 'eng', 'fra', 'deu', 'spa']);
    const audio: Audio[] = [
      {
        codec:
          video.height >= 2160
            ? pick(['truehd', 'eac3', 'dts'])
            : pick(['ac3', 'eac3', 'dts', 'aac']),
        language: lang,
        channels: 6,
      },
    ];
    if (rnd() < 0.55)
      audio.push({
        codec: 'ac3',
        language: lang === 'eng' ? pick(['deu', 'fra', 'spa']) : 'eng',
        channels: 6,
      });
    if (rnd() < 0.25) audio.push({ codec: 'aac', language: 'eng', channels: 2 });
    const subtitles = ['eng', ...(rnd() < 0.5 ? [pick(['fra', 'deu', 'spa', 'ita'])] : [])];
    // The real ones keep their fixture's track layout (English and German audio), so the plan and
    // trace they really ran fit.
    const shape = REAL_SHAPES[i];
    if (shape) {
      audio.splice(0, audio.length, ...shape.audio);
      subtitles.splice(0, subtitles.length, ...shape.subtitles);
    }
    return {
      library: 'movies',
      title,
      year,
      season: null,
      episode: null,
      folder,
      path: join(folder, `${name}.mkv`),
      poster: join(folder, 'poster.jpg'),
      video,
      audio,
      subtitles: shape || rnd() >= 0.1 ? subtitles : [],
      seconds,
      sizeBytes: Math.round((kbps * 1000 * seconds) / 8),
      outcome,
      ratio,
      finishedAt: null,
    } satisfies Item;
  });
}

function showItems(media: string): Item[] {
  const rnd = prng(7);
  const out: Item[] = [];
  for (const show of SHOWS) {
    const name = `${show.title} (${show.year})`;
    const folder = join(media, 'TV Shows', name);
    show.seasons.forEach((count, s) => {
      for (let e = 1; e <= count; e++) {
        const code = `S${String(s + 1).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
        const seasonFolder = join(folder, `Season ${String(s + 1).padStart(2, '0')}`);
        const seconds = Math.round((show.minutes + rnd() * 2) * 60);
        const kbps =
          show.video.height >= 2160
            ? 12_000 + rnd() * 4_000
            : show.video.height >= 1080
              ? 6_500 + rnd() * 3_500
              : 3_800 + rnd() * 1_200;
        const outcome: Outcome = show.hevc
          ? 'nothing_to_do'
          : rnd() < 0.08
            ? 'kept_original'
            : 'done';
        out.push({
          library: 'shows',
          title: show.title,
          year: show.year,
          season: s + 1,
          episode: e,
          folder: seasonFolder,
          path: join(seasonFolder, `${name} - ${code}.mkv`),
          poster: join(folder, 'poster.jpg'),
          video: show.video,
          audio: [
            { codec: show.hevc ? 'eac3' : 'aac', language: 'eng', channels: show.hevc ? 6 : 2 },
          ],
          subtitles: ['eng'],
          seconds,
          sizeBytes: Math.round((kbps * 1000 * seconds) / 8),
          outcome,
          ratio: outcome === 'kept_original' ? 0.9 + rnd() * 0.06 : 0.38 + rnd() * 0.2,
          finishedAt: null,
        });
      }
    });
  }
  return out;
}

/** Spreads the week's finished jobs over the seven days before SHOWCASE_NOW, newest last. */
function schedule(items: Item[]): void {
  const rnd = prng(3);
  const ran = items.filter(
    (it) =>
      it.outcome !== 'not_yet' &&
      !(it.library === 'movies' && MOVIES.findIndex(([t]) => t === it.title) < 5),
  );
  // Interleave the libraries the way a catch-up scan feeds them, then space them out.
  ran.sort((a, b) => hash(a.path) - hash(b.path));
  const start = NOW - 7 * 24 * HOUR + 2 * HOUR;
  // Leave the last few hours to the real jobs the screenshots open.
  const end = NOW - 4 * HOUR;
  ran.forEach((it, i) => {
    const t = start + ((end - start) * (i + 0.2 + rnd() * 0.6)) / ran.length;
    it.finishedAt = Math.round(t / 1000) * 1000;
  });
}

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

let cached: { media: string; items: Item[] } | null = null;
function library(media: string): Item[] {
  if (cached?.media === media) return cached.items;
  const items = [...movieItems(media), ...showItems(media)];
  schedule(items);
  cached = { media, items };
  return items;
}

/** Each title's folder and poster, for take.ts to make before the server starts. */
export function showcaseFolders(
  media: string,
): { folder: string; poster: { path: string; title: string; colour: string } | null }[] {
  const seen = new Set<string>();
  return library(media).flatMap((it) => {
    const out = [];
    const first = !seen.has(it.poster);
    seen.add(it.poster);
    if (first && it.library === 'shows') {
      const showFolder = join(it.poster, '..');
      out.push({
        folder: showFolder,
        poster: { path: it.poster, title: it.title, colour: colour(it.title) },
      });
    }
    out.push({
      folder: it.folder,
      poster:
        first && it.library === 'movies'
          ? { path: it.poster, title: it.title, colour: colour(it.title) }
          : null,
    });
    return out;
  });
}

const colour = (title: string) => COLOURS[hash(title) % COLOURS.length] as string;

// ---- probes ----

const VIDEO_PROFILE: Record<Codec, string> = {
  h264: 'high',
  hevc: 'main',
  mpeg2video: 'main',
  vc1: 'advanced',
};

function stream(index: number, s: Record<string, JsonValue>): Record<string, JsonValue> {
  return {
    index,
    language: null,
    title: null,
    default: false,
    forced: false,
    attachedPic: false,
    dispositions: [],
    width: null,
    height: null,
    profile: null,
    level: null,
    pixelFormat: null,
    bitDepth: null,
    hdr: null,
    channels: null,
    sampleRate: null,
    bitrateKbps: null,
    frameRate: null,
    tagBitrateKbps: null,
    ...s,
  };
}

function videoStream(v: Video): Record<string, JsonValue> {
  return stream(0, {
    type: 'video',
    codec: v.codec,
    default: true,
    width: v.width,
    height: v.height,
    profile: v.codec === 'hevc' && v.bitDepth === 10 ? 'main 10' : VIDEO_PROFILE[v.codec],
    level: v.height >= 2160 ? (v.codec === 'hevc' ? 153 : 51) : v.codec === 'hevc' ? 120 : 41,
    pixelFormat: v.bitDepth === 10 ? 'yuv420p10le' : 'yuv420p',
    bitDepth: v.bitDepth,
    hdr: v.hdr,
    frameRate: 23.976,
  });
}

/** A probe as the engine stores it (no raw ffprobe output). */
function probeOf(it: Item, video: Video, sizeBytes: number): Record<string, JsonValue> {
  const streams = [
    videoStream(video),
    ...it.audio.map((a, i) =>
      stream(1 + i, {
        type: 'audio',
        codec: a.codec,
        language: a.language,
        default: i === 0,
        profile: a.codec === 'aac' ? 'lc' : null,
        channels: a.channels,
        sampleRate: 48000,
        tagBitrateKbps: AUDIO_KBPS[a.codec] ?? null,
      }),
    ),
    ...it.subtitles.map((l, i) =>
      stream(1 + it.audio.length + i, { type: 'subtitle', codec: 'subrip', language: l }),
    ),
  ];
  return {
    container: 'mkv',
    formatName: 'matroska,webm',
    durationSeconds: it.seconds,
    sizeBytes,
    bitrateKbps: Math.round((sizeBytes * 8) / it.seconds) / 1000,
    streams,
    chapters: it.library === 'movies' ? 24 : 6,
  };
}

/** What a muxer tags each audio codec with; TrueHD is variable and has no tag. */
const AUDIO_KBPS: Record<string, number> = { eac3: 640, ac3: 448, aac: 160, dts: 1509 };

const HEVC_OUT = (v: Video): Video => ({
  ...v,
  codec: 'hevc',
  bitDepth: v.hdr === 'none' ? 8 : 10,
});

/**
 * A real job's stored JSON restyled to `it`: its video's codec, size and depth, its audio's codec
 * and channels, and its numbers in the step reasons. Stream order and actions stay as they ran.
 */
function restyle(value: JsonValue, it: Item, video: Video): JsonValue {
  if (Array.isArray(value)) return value.map((v) => restyle(v, it, video));
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(value)) out[k] = restyle(v as JsonValue, it, video);
  const type = out.type;
  const index = typeof out.sourceIndex === 'number' ? out.sourceIndex : out.index;
  if (type === 'audio' && typeof index === 'number') {
    const a = it.audio[(index as number) - 1] ?? it.audio[0];
    if (a && 'codec' in out && out.codec !== null) out.codec = a.codec;
    if (a && 'channels' in out && out.channels !== null) out.channels = a.channels;
    if ('profile' in out) out.profile = a?.codec === 'aac' ? 'lc' : null;
  }
  if (type === 'video') {
    for (const key of ['width', 'height'] as const) if (key in out) out[key] = video[key];
    if ('frameRate' in out) out.frameRate = 23.976;
  }
  return out;
}

const mbps = (kbps: number) => `${(kbps / 1000).toFixed(1)} Mb/s`;

/** A trace entry restyled: findings, settings and the numbers in its sentence. */
function restyleTrace(
  entry: JsonValue,
  it: Item,
  kbps: number,
  savedPercent: number | null,
): JsonValue {
  const e = restyle(entry, it, it.video) as Record<string, JsonValue>;
  const findings = e.findings as Record<string, JsonValue> | undefined;
  if (findings && 'height' in findings) findings.height = it.video.height;
  if (findings && 'bitrateKbps' in findings) findings.bitrateKbps = Math.round(kbps);
  if (findings && 'savedPercent' in findings && savedPercent !== null)
    findings.savedPercent = Math.round(savedPercent * 10) / 10;
  const changes = e.changes as { converted?: Record<string, JsonValue>[] } | undefined;
  for (const c of changes?.converted ?? []) {
    if (typeof c.bitrateKbps === 'number') c.bitrateKbps = Math.floor(kbps);
  }
  if (typeof e.reason === 'string') {
    e.reason = e.reason
      .replace(/\b\d{3,4}p\b/, `${it.video.height}p`)
      .replace(/at most [\d.]+ Mb\/s/, `at most ${mbps(kbps)}`)
      .replace(
        /saved -?[\d.]+%/,
        savedPercent === null ? '$&' : `saved ${savedPercent.toFixed(1)}%`,
      );
  }
  return e;
}

function restyleCommand(
  command: string | null,
  kbps: number,
  from?: string,
  to?: string,
): string | null {
  if (command === null) return null;
  let c = command
    .replace(/-maxrate:(\d+) \d+k/, `-maxrate:$1 ${Math.floor(kbps)}k`)
    .replace(/-bufsize:(\d+) \d+k/, `-bufsize:$1 ${Math.floor(kbps) * 2}k`);
  if (from && to) c = c.split(from).join(to);
  return c;
}

// ---- disk ----

/** A sparse file of `size` bytes at `path` (nothing is written), dated well before the week. */
function sparse(path: string, size: number) {
  const fd = openSync(path, 'w');
  try {
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
  const old = new Date(NOW - 60 * 24 * HOUR);
  utimesSync(path, old, old);
}

function fingerprintOf(path: string) {
  const s = statSync(path);
  return {
    sizeBytes: s.size,
    mtimeMs: Math.floor(s.mtimeMs),
    ino: s.ino,
    dev: s.dev,
    nlink: s.nlink,
  };
}

// ---- seeding ----

const iso = (ms: number) => new Date(ms).toISOString();
/** About the time libx265 takes on a CPU: a little over real time for 1080p, more for 4K. */
const encodeMs = (it: Item) => it.seconds * 1000 * (it.video.height >= 2160 ? 2.6 : 0.9);

/** A raw update for what the repositories never change after the fact (times, sizes). */
function patchRow(
  db: Database,
  table: string,
  key: string,
  id: string,
  values: Record<string, unknown>,
) {
  const cols = Object.keys(values);
  db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE ${key} = ?`).run(
    ...cols.map((c) => values[c]),
    id,
  );
}

function mediaOf(it: Item): StoredJobMedia {
  return {
    kind: it.library === 'movies' ? 'movie' : 'episode',
    title: it.title,
    year: it.year,
    season: it.season,
    episode: it.episode,
    episodeTitle: null,
    source: 'filename',
    posterPath: it.poster,
    ...(it.library === 'shows' ? { showPosterPath: it.poster } : {}),
  } as StoredJobMedia;
}

export function seedShowcase(dbFile: string, media: string, ids: ShowcaseIds): void {
  const db = openDatabase(dbFile);
  try {
    db.transaction(() => seed(db, media, ids))();
  } finally {
    db.close();
  }
}

function seed(db: Database, media: string, ids: ShowcaseIds): void {
  const items = library(media);
  const admin = findUserByUsername(db, 'admin');
  if (!admin) throw new Error('no admin user');
  const libraryId = (it: Item) =>
    it.library === 'movies' ? ids.libraries.movies : ids.libraries.shows;
  const workflowOf = (it: Item) =>
    it.library === 'movies' ? ids.workflows.saveSpace : ids.workflows.shows;
  const byTitle = (title: string) => {
    const it = items.find((x) => x.library === 'movies' && x.title === title);
    if (!it) throw new Error(`no item ${title}`);
    return it;
  };
  const real = {
    replaced: byTitle('Night of the Living Dead'),
    nothingToDo: byTitle('Charade'),
    failed: byTitle('Carnival of Souls'),
    dryRun: byTitle('The Last Man on Earth'),
    approval: byTitle('His Girl Friday'),
    qualityGate: byTitle('The Man with the Golden Arm'),
    subtitles: byTitle('Detour'),
  };
  // Not run this week (the spread stays as it was), but replaced by its real job just now.
  real.qualityGate.outcome = 'done';
  // Its workflow scales down to 1080p, so a 1080p source keeps its size, as the real run did.
  real.qualityGate.video = FHD;
  real.qualityGate.ratio = 0.47;
  const template = templateOf(db, ids.realJobs.replaced);
  const nothingTemplate = templateOf(db, ids.realJobs.nothingToDo);

  // Files: a sparse stand-in at each path (the approval's source stays real: its job resumes on it).
  const fileIds = new Map<Item, string>();
  for (const it of items) {
    const kept = it === real.approval;
    const encoded = it.outcome === 'done';
    const size = encoded ? Math.round(it.sizeBytes * it.ratio) : it.sizeBytes;
    if (!kept) sparse(it.path, size);
    const probe =
      it === real.failed
        ? null
        : probeOf(it, encoded ? HEVC_OUT(it.video) : it.video, kept ? it.sizeBytes : size);
    const row = upsertFile(
      db,
      {
        libraryId: libraryId(it),
        path: it.path,
        fingerprint: fingerprintOf(it.path),
        lastProbe: probe,
      },
      new Date(NOW - 8 * 24 * HOUR),
    );
    if (it === real.failed) patchRow(db, 'files', 'id', row.id, { last_probe: null });
    fileIds.set(it, row.id);
  }

  // The workflows were set up before the week began.
  const setUp = iso(NOW - 10 * 24 * HOUR - 3 * HOUR);
  for (const id of Object.values(ids.workflows)) {
    patchRow(db, 'workflows', 'id', id, {
      created_at: setUp,
      updated_at: setUp,
      activated_at: setUp,
    });
    patchRow(db, 'workflow_versions', 'workflow_id', id, { created_at: setUp });
  }

  // Nine days ago: a dry run over the whole Movies folder, as the example's note suggests.
  const dryRunAt = NOW - 9 * 24 * HOUR;
  const movieDryRun = crypto.randomUUID();
  insertRun(
    db,
    {
      id: movieDryRun,
      libraryId: ids.libraries.movies,
      workflowId: ids.workflows.saveSpace,
      workflowVersion: 1,
      requestedPath: join(media, 'Movies'),
      dryRun: true,
      testEncode: false,
      force: false,
      createdBy: admin.id,
    },
    new Date(dryRunAt),
  );
  items
    .filter((it) => it.library === 'movies' && it !== real.failed)
    .forEach((it, i) => {
      const hevc = it.video.codec === 'hevc';
      const t = dryRunAt + 60_000 + i * 4_000;
      addJob(db, {
        it,
        runId: movieDryRun,
        libraryId: ids.libraries.movies,
        fileId: fileIds.get(it) ?? null,
        workflowId: ids.workflows.saveSpace,
        dryRun: true,
        state: hevc ? 'nothing_to_do' : 'dry_run',
        reason: hevc ? nothingTemplate.reason : null,
        queuedAt: dryRunAt,
        startedAt: t,
        finishedAt: t + 2_000,
        probe: probeOf(it, it.video, it.sizeBytes),
        result: hevc
          ? null
          : {
              outcome: 'dry_run',
              beforeBytes: it.sizeBytes,
              afterBytes: null,
              plan: restyle(template.plan as JsonValue, it, HEVC_OUT(it.video)) as JobPlan,
              command: null,
              outputProbe: null,
              replacedTo: null,
            },
      });
    });

  // The week: one catch-up run a day per library, each job on the day it finished.
  const runs = new Map<string, string>();
  const runFor = (it: Item, finishedAt: number) => {
    const day = new Date(finishedAt).toISOString().slice(0, 10);
    const key = `${it.library}:${day}`;
    let id = runs.get(key);
    if (!id) {
      id = crypto.randomUUID();
      insertRun(
        db,
        {
          id,
          libraryId: libraryId(it),
          workflowId: workflowOf(it),
          workflowVersion: 1,
          requestedPath: join(media, it.library === 'movies' ? 'Movies' : 'TV Shows'),
          dryRun: false,
          testEncode: false,
          force: false,
          createdBy: 'system:catch-up',
          source: 'library',
        },
        new Date(Date.parse(`${day}T00:05:00Z`)),
      );
      runs.set(key, id);
    }
    return id;
  };
  for (const it of items) {
    if (it.finishedAt === null) continue;
    const encodes = it.outcome === 'done' || it.outcome === 'kept_original';
    const took = encodes ? encodeMs(it) : 4_000;
    const startedAt = it.finishedAt - took;
    const kbps = (it.sizeBytes * 8) / it.seconds / 1000;
    const after = Math.round(it.sizeBytes * it.ratio);
    const saved = (1 - it.ratio) * 100;
    const out = HEVC_OUT(it.video);
    addJob(db, {
      it,
      runId: runFor(it, it.finishedAt),
      libraryId: libraryId(it),
      fileId: fileIds.get(it) ?? null,
      workflowId: workflowOf(it),
      dryRun: false,
      state: it.outcome as JobState,
      reason:
        it.outcome === 'kept_original'
          ? `saved only ${saved.toFixed(1)}%, below 15%`
          : it.outcome === 'nothing_to_do'
            ? nothingTemplate.reason
            : null,
      queuedAt: Date.parse(`${iso(it.finishedAt).slice(0, 10)}T00:05:00Z`),
      startedAt,
      finishedAt: it.finishedAt,
      probe: probeOf(it, it.video, it.sizeBytes),
      result:
        it.outcome === 'nothing_to_do'
          ? {
              outcome: 'nothing_to_do',
              beforeBytes: it.sizeBytes,
              afterBytes: null,
              plan: nothingTemplate.plan,
              command: null,
              outputProbe: null,
              replacedTo: null,
            }
          : {
              outcome: it.outcome as JobState,
              beforeBytes: it.sizeBytes,
              afterBytes: after,
              plan: restyle(template.plan as JsonValue, it, out) as JobPlan,
              command: restyleCommand(template.command, kbps, template.path, it.path),
              outputProbe: probeOf(it, out, after),
              replacedTo: it.outcome === 'done' ? 'recycle' : null,
            },
    });
  }

  // The real jobs, restyled: the newest of the week.
  restyleReal(db, ids.realJobs.replaced, real.replaced, {
    startedAt: NOW - 28 * 60_000 - encodeMs(real.replaced),
    finishedAt: NOW - 28 * 60_000,
    afterBytes: Math.round(real.replaced.sizeBytes * real.replaced.ratio),
  });
  restyleReal(db, ids.realJobs.nothingToDo, real.nothingToDo, {
    startedAt: NOW - 3.1 * HOUR,
    finishedAt: NOW - 3.1 * HOUR + 3_000,
    afterBytes: null,
  });
  restyleReal(db, ids.realJobs.failed, real.failed, {
    startedAt: NOW - 2.4 * HOUR,
    finishedAt: NOW - 2.4 * HOUR + 2_000,
    afterBytes: null,
  });
  real.dryRun.ratio = 0.41;
  restyleReal(db, ids.realJobs.dryRun, real.dryRun, {
    startedAt: NOW - 1.3 * HOUR - encodeMs(real.dryRun),
    finishedAt: NOW - 1.3 * HOUR,
    afterBytes: Math.round(real.dryRun.sizeBytes * real.dryRun.ratio),
  });
  restyleReal(db, ids.realJobs.qualityGate, real.qualityGate, {
    startedAt: NOW - 5.9 * HOUR,
    finishedAt: NOW - 4.4 * HOUR,
    afterBytes: Math.round(real.qualityGate.sizeBytes * real.qualityGate.ratio),
  });
  // Only subtitle files written: the video is as it was, at the size it was.
  restyleReal(db, ids.realJobs.subtitles, real.subtitles, {
    startedAt: NOW - 4.6 * HOUR,
    finishedAt: NOW - 4.6 * HOUR + 6_000,
    afterBytes: real.subtitles.sizeBytes,
    output: real.subtitles.video,
  });
  real.approval.ratio = 0.44;
  restyleReal(db, ids.realJobs.approval, real.approval, {
    startedAt: NOW - 4.2 * HOUR,
    finishedAt: null,
    afterBytes: Math.round(real.approval.sizeBytes * real.approval.ratio),
  });
}

interface Template {
  plan: JobPlan | null;
  command: string | null;
  reason: string | null;
  path: string;
}

function templateOf(db: Database, jobId: string): Template {
  const job = findJob(db, jobId);
  const result = findJobResult(db, jobId);
  if (!job) throw new Error(`no job ${jobId}`);
  return {
    plan: result?.plan ?? null,
    command: result?.command ?? null,
    reason: job.reason,
    path: job.path,
  };
}

interface NewJob {
  it: Item;
  runId: string;
  libraryId: string;
  fileId: string | null;
  workflowId: string;
  dryRun: boolean;
  state: JobState;
  reason: string | null;
  queuedAt: number;
  startedAt: number;
  finishedAt: number;
  probe: JsonValue;
  result: Pick<
    JobResultRow,
    'outcome' | 'beforeBytes' | 'afterBytes' | 'plan' | 'command' | 'outputProbe' | 'replacedTo'
  > | null;
}

const fingerprintKeyOf = (path: string) => {
  const f = fingerprintOf(path);
  return `${f.dev}:${f.ino}:${f.sizeBytes}:${f.mtimeMs}`;
};

function addJob(db: Database, j: NewJob): void {
  const id = crypto.randomUUID();
  insertJob(
    db,
    {
      id,
      runId: j.runId,
      libraryId: j.libraryId,
      fileId: j.fileId,
      path: j.it.path,
      workflowId: j.workflowId,
      workflowVersion: 1,
      dryRun: j.dryRun,
      testEncode: false,
      state: 'queued',
      priority: 0,
      media: mediaOf(j.it),
    },
    new Date(j.queuedAt),
  );
  setJobProbe(db, id, j.probe);
  updateJob(
    db,
    id,
    {
      state: j.state,
      reason: j.reason,
      startedAt: iso(j.startedAt),
      finishedAt: iso(j.finishedAt),
      lane: null,
    },
    new Date(j.finishedAt),
  );
  if (j.result) {
    insertJobResult(db, {
      jobId: id,
      // What the library pages compare with the file now: a replace wrote the file that is there.
      fingerprint: j.result.replacedTo ? `showcase-source:${id}` : fingerprintKeyOf(j.it.path),
      workflowId: j.workflowId,
      workflowVersion: 1,
      estimatedBytes: null,
      logPath: null,
      warnings: [],
      problems: [],
      nodeProblems: [],
      sourceDamaged: false,
      outputFingerprint: j.result.replacedTo ? fingerprintKeyOf(j.it.path) : null,
      sourceHash: null,
      outputHash: null,
      createdAt: iso(j.finishedAt),
      ...j.result,
    });
  }
}

/** A job that really ran, given the item's sizes and the week's times. */
function restyleReal(
  db: Database,
  jobId: string,
  it: Item,
  t: {
    startedAt: number;
    finishedAt: number | null;
    afterBytes: number | null;
    /** The result's video; HEVC at the source's size unless given. */
    output?: Video;
  },
): void {
  const job = findJob(db, jobId);
  if (!job) throw new Error(`no job ${jobId}`);
  const kbps = (it.sizeBytes * 8) / it.seconds / 1000;
  const saved = t.afterBytes === null ? null : (1 - t.afterBytes / it.sizeBytes) * 100;
  const out = t.output ?? HEVC_OUT(it.video);
  const end = t.finishedAt ?? t.startedAt + it.seconds * 1000 * 0.9;

  const probe = findJobProbe(db, jobId);
  if (probe !== null) setJobProbe(db, jobId, probeOf(it, it.video, it.sizeBytes));
  patchRow(db, 'jobs', 'id', jobId, {
    queued_at: iso(t.startedAt - 40_000),
    started_at: iso(t.startedAt),
    finished_at: t.finishedAt === null ? null : iso(t.finishedAt),
    updated_at: iso(end),
    media: JSON.stringify(mediaOf(it)),
  });

  const result = findJobResult(db, jobId);
  if (result) {
    patchRow(db, 'job_results', 'job_id', jobId, {
      before_bytes: it.sizeBytes,
      after_bytes: t.afterBytes,
      plan:
        result.plan === null ? null : JSON.stringify(restyle(result.plan as JsonValue, it, out)),
      command: restyleCommand(result.command, kbps),
      ...(result.replacedTo ? { output_fingerprint: fingerprintKeyOf(it.path) } : {}),
      output_probe: t.afterBytes === null ? null : JSON.stringify(probeOf(it, out, t.afterBytes)),
      created_at: iso(end),
    });
  }
  // The log keeps what ffmpeg said, less x265's note about a source below 720p (the fixture's).
  if (result?.logPath && existsSync(result.logPath)) {
    const lines = readFileSync(result.logPath, 'utf8').split('\n');
    writeFileSync(result.logPath, lines.filter((l) => !l.includes('Source height')).join('\n'));
  }
  const approval = findApproval(db, jobId);
  if (approval && t.afterBytes !== null) {
    const resume = findApprovalResume(db, jobId);
    // A restart picks the result up again only when the parked file is the size it was parked at.
    if (typeof resume?.outputPath === 'string') truncateSync(resume.outputPath, t.afterBytes);
    deleteApproval(db, jobId);
    insertApproval(
      db,
      {
        ...approval,
        parkedAt: iso(end),
        expiresAt: iso(end + 7 * 24 * HOUR),
        beforeBytes: it.sizeBytes,
        afterBytes: t.afterBytes,
        plan:
          approval.plan === null ? null : (restyle(approval.plan as JsonValue, it, out) as JobPlan),
        outputProbe: probeOf(it, out, t.afterBytes),
      },
      (resume ?? null) as JsonValue,
    );
  }

  // The trace: the plan's steps at the start, what came after at the end.
  for (const entry of listTrace(db, jobId)) {
    const e = restyleTrace(entry as unknown as JsonValue, it, kbps, saved) as Record<
      string,
      JsonValue
    >;
    const at = (e.seq as number) <= 7 && e.phase !== 'finish' ? t.startedAt : end;
    e.startedAt = iso(at);
    e.endedAt = iso(at);
    db.prepare('UPDATE job_trace SET entry = ? WHERE job_id = ? AND seq = ?').run(
      JSON.stringify(e),
      jobId,
      e.seq,
    );
  }
}
