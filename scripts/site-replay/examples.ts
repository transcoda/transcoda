// The four examples the website replays (scripts/site-replay/record.ts): each workflow, the clips
// it runs on, and the state each job must end in. Clips are a few seconds of ffmpeg's test picture,
// named after public-domain films and shows; the site shows other sizes (apps/web/src/site/).
// Core nodes only, so the recording needs no plugin.
import { execFile } from 'node:child_process';
import { open, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { ShownLibrary } from './library-input.ts';

const run = promisify(execFile);

export interface Clip {
  title: string;
  /** Makes the clip at `file` (an .mkv), and any file next to it. */
  make: (file: string) => Promise<void>;
}

export interface Example {
  /** The id the site knows the example by. */
  id: string;
  name: string;
  graph: {
    formatVersion: 2;
    kind: 'workflow';
    nodes: unknown[];
    edges: unknown[];
    groups: unknown[];
  };
  /** The library the site shows the example's Library input taking files from (library-input.ts). */
  library: ShownLibrary;
  clips: Clip[];
  /** The state each clip's job must end in, in order; anything else keeps the last recording. */
  expected: string[];
}

const MEDIA: ShownLibrary = { id: 'library-media', name: 'Media' };
const MOVIES: ShownLibrary = { id: 'library-movies', name: 'Movies' };
const SHOWS: ShownLibrary = { id: 'library-shows', name: 'Shows' };

const SECONDS = 6;
const TESTSRC = ['-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${SECONDS}`];
const SINE = ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${SECONDS}`];
const AUDIO = ['-c:a', 'aac', '-b:a', '32k', '-ac', '2'];
const LEAN_H264 = ['-c:v', 'libx264', '-crf', '30', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
/** Writes each stream's default flag as given (no flag inferred for the first track of a kind). */
const PASSTHROUGH = ['-default_mode', 'passthrough'];

const ffmpeg = (args: string[]) => run('ffmpeg', ['-v', 'error', '-y', ...args]);

/** A two-cue subtitle file. */
async function srt(file: string, line: string): Promise<void> {
  await writeFile(
    file,
    `1\n00:00:00,500 --> 00:00:02,500\n${line}\n\n2\n00:00:03,000 --> 00:00:05,000\n${line}\n`,
  );
}

const node = (
  id: string,
  type: string,
  x: number,
  y: number,
  settings: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) => ({ id, type, typeVersion: 1, settings, position: { x, y }, ...extra });

const edge = (from: string, to: string, port = 'file', toPort = 'file') => ({
  id: `${from}-${to}`,
  from: { node: from, port },
  to: { node: to, port: toPort },
});

// --- Tidy tracks ---------------------------------------------------------------------------------

interface Track {
  language: string;
  default?: boolean;
}

/**
 * A clip with these audio tracks (the one sine, mapped again for each) and subtitle tracks (one
 * small .srt each).
 */
async function withTracks(file: string, audio: Track[], subtitles: Track[]): Promise<void> {
  const subs = subtitles.map((_, i) => `${file}.${i}.srt`);
  for (const [i, s] of subs.entries()) await srt(s, `Subtitle ${i + 1}`);
  const meta = (kind: 'a' | 's', tracks: Track[]) =>
    tracks.flatMap((t, i) => [
      `-metadata:s:${kind}:${i}`,
      `language=${t.language}`,
      `-disposition:${kind}:${i}`,
      t.default ? 'default' : '0',
    ]);
  await ffmpeg([
    ...TESTSRC,
    ...SINE,
    ...subs.flatMap((s) => ['-i', s]),
    '-map',
    '0:v',
    ...audio.flatMap(() => ['-map', '1:a']),
    ...subs.flatMap((_, i) => ['-map', `${i + 2}:s`]),
    ...LEAN_H264,
    ...AUDIO,
    '-c:s',
    'srt',
    ...meta('a', audio),
    ...meta('s', subtitles),
    ...PASSTHROUGH,
    file,
  ]);
  await Promise.all(subs.map((s) => rm(s)));
}

const tidyTracks: Example = {
  id: 'tidy-tracks',
  name: 'Tidy tracks',
  graph: {
    formatVersion: 2,
    kind: 'workflow',
    groups: [],
    nodes: [
      node('input', 'core:input-manual', 0, 0),
      node('languages', 'core:keep-languages', 240, 0, {
        languages: ['en'],
        keepOriginal: true,
        keepUntagged: true,
      }),
      node('duplicates', 'core:remove-duplicate-audio', 480, 0),
      node('defaults', 'core:set-default-track', 720, 0, {
        audioLanguages: ['en'],
        subtitleLanguages: [],
      }),
      node('render', 'core:render', 960, 0),
      node('replace', 'core:replace-original', 1200, 0),
    ],
    edges: [
      edge('input', 'languages'),
      edge('languages', 'duplicates'),
      edge('duplicates', 'defaults'),
      edge('defaults', 'render'),
      edge('render', 'replace', 'done'),
    ],
  },
  library: MOVIES,
  clips: [
    {
      // A release with every dub: four languages go, the English copy goes, English becomes default.
      title: 'The General (1926)',
      make: (file) =>
        withTracks(
          file,
          [
            { language: 'fre', default: true },
            { language: 'eng' },
            { language: 'eng' },
            { language: 'ger' },
            { language: 'spa' },
            { language: 'ita' },
          ],
          [
            { language: 'eng' },
            { language: 'fre' },
            { language: 'ger' },
            { language: 'spa' },
            { language: 'ita' },
          ],
        ),
    },
    {
      // English twice: only the copy goes.
      title: 'Detour (1945)',
      make: (file) =>
        withTracks(
          file,
          [{ language: 'eng', default: true }, { language: 'eng' }],
          [{ language: 'eng' }],
        ),
    },
    {
      // Already tidy: nothing to do.
      title: 'Nosferatu (1922)',
      make: (file) => withTracks(file, [{ language: 'eng', default: true }], [{ language: 'eng' }]),
    },
  ],
  expected: ['done', 'done', 'nothing_to_do'],
};

// --- Embed subtitles -----------------------------------------------------------------------------

/** A clip with no subtitles, and these subtitle files next to it (`<name>.<parts>.srt`). */
async function withSidecars(file: string, parts: string[]): Promise<void> {
  await ffmpeg([...TESTSRC, ...SINE, '-map', '0:v', '-map', '1:a', ...LEAN_H264, ...AUDIO, file]);
  const base = file.replace(/\.mkv$/, '');
  for (const p of parts) await srt(`${base}.${p}.srt`, `Subtitle (${p})`);
}

const embedSubtitles: Example = {
  id: 'embed-subtitles',
  name: 'Embed subtitles',
  graph: {
    formatVersion: 2,
    kind: 'workflow',
    groups: [],
    nodes: [
      node('input', 'core:input-manual', 0, 0),
      node('embed', 'core:embed-sidecar-subtitles', 240, 0, {
        languages: [],
        afterEmbed: 'recycle',
        skipExisting: true,
      }),
      node('render', 'core:render', 480, 0),
      node('replace', 'core:replace-original', 720, 0),
    ],
    edges: [edge('input', 'embed'), edge('embed', 'render'), edge('render', 'replace', 'done')],
  },
  library: MOVIES,
  clips: [
    {
      title: 'Plan 9 from Outer Space (1957)',
      make: (file) => withSidecars(file, ['en', 'en.forced']),
    },
    { title: 'Charade (1963)', make: (file) => withSidecars(file, []) },
    { title: 'The Lost World (1925)', make: (file) => withSidecars(file, ['en', 'de', 'fr']) },
  ],
  expected: ['done', 'nothing_to_do', 'done'],
};

// --- Check for damage ----------------------------------------------------------------------------

/** A clip with AC-3 audio (one frame per 32 ms): the frames to damage are easy to find. */
async function ac3Clip(file: string): Promise<void> {
  await ffmpeg([
    ...TESTSRC,
    ...SINE,
    '-map',
    '0:v',
    '-map',
    '1:a',
    ...LEAN_H264,
    '-c:a',
    'ac3',
    '-b:a',
    '192k',
    '-ac',
    '2',
    file,
  ]);
}

/**
 * Overwrites the payload of audio frames `from` to `to` (past each sync word), as a bad disk or a
 * broken download would: past the first seconds, so Check source does not take it for a cut start.
 */
async function damage(file: string, from: number, to: number): Promise<void> {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'packet=pos,size',
    '-of',
    'json',
    file,
  ]);
  const packets = (JSON.parse(stdout) as { packets: { pos: string; size: string }[] }).packets;
  const f = await open(file, 'r+');
  try {
    for (const p of packets.slice(from, to + 1)) {
      const junk = Buffer.alloc(Math.min(256, Number(p.size) - 8), 0xa5);
      await f.write(junk, 0, junk.length, Number(p.pos) + 8);
    }
  } finally {
    await f.close();
  }
}

/** Where Notify webhook posts: a listener record.ts runs (the site never shows the address). */
export const HOOK_PATH = '/needs-attention';

const checkForDamage = (hookUrl: string): Example => ({
  id: 'check-for-damage',
  name: 'Check for damage',
  graph: {
    formatVersion: 2,
    kind: 'workflow',
    groups: [],
    nodes: [
      node('input', 'core:input-manual', 0, 0),
      node('check', 'core:check-source', 240, 0, { decodeVideo: true }),
      node('notify', 'core:notify-webhook', 480, 120, { url: hookUrl, method: 'POST' }),
    ],
    edges: [edge('input', 'check'), edge('check', 'notify', 'damaged')],
  },
  library: SHOWS,
  clips: [
    { title: 'Flash Gordon (1954) S01E02', make: ac3Clip },
    {
      title: 'Flash Gordon (1954) S01E03',
      make: async (file) => {
        await ac3Clip(file);
        await damage(file, 100, 130);
      },
    },
    { title: 'Flash Gordon (1954) S01E04', make: ac3Clip },
  ],
  expected: ['nothing_to_do', 'kept_original', 'nothing_to_do'],
});

const saveSpace = (graph: Example['graph']): Example => ({
  id: 'save-space',
  name: 'Save space',
  graph,
  library: MEDIA,
  clips: [
    {
      // Oversized H.264: HEVC shrinks it well past the gate's 15 %, so the original is replaced.
      title: 'Night of the Living Dead (1968)',
      make: (file) =>
        saveSpaceClip(file, ['-c:v', 'libx264', '-crf', '10', '-preset', 'ultrafast']),
    },
    {
      // Already HEVC: "Already HEVC?" takes Yes, which leads nowhere.
      title: 'Flash Gordon (1954) S01E01',
      make: (file) =>
        saveSpaceClip(file, ['-c:v', 'libx265', '-crf', '28', '-x265-params', 'log-level=error']),
    },
    {
      // H.264 that is already lean: HEVC at the example's quality saves too little, the gate says No.
      title: 'His Girl Friday (1940)',
      make: (file) => saveSpaceClip(file, ['-c:v', 'libx264', '-crf', '22', '-preset', 'medium']),
    },
  ],
  expected: ['done', 'nothing_to_do', 'kept_original'],
});

/** Save space's clips: three seconds, mono audio, as they were first recorded. */
async function saveSpaceClip(file: string, video: string[]): Promise<void> {
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=24:duration=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=3',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-c:a',
    'aac',
    '-b:a',
    '32k',
    '-ac',
    '1',
    ...video,
    '-pix_fmt',
    'yuv420p',
    file,
  ]);
}

/** The examples in the order the site plays them. */
export function examples(saveSpaceGraph: Example['graph'], hookUrl: string): Example[] {
  return [saveSpace(saveSpaceGraph), tidyTracks, embedSubtitles, checkForDamage(hookUrl)];
}
