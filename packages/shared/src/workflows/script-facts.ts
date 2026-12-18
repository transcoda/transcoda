import type { ScriptFacts, ScriptStreamFacts } from './script.ts';

/**
 * The facts a script gets (`ScriptFacts`, version 1) as data the editor can walk: what `facts.`
 * and `facts.audio[0].` complete to, with the type and a line about each field. The shape is
 * checked against the `ScriptFacts` type the server builds the facts with (`ShapeOf` below), so a
 * field added to or removed from the facts fails the type check until it is described here too.
 */
export interface ScriptFactNode {
  /** The type as the docs write it: 'string', 'number | null', 'Stream[]'. */
  type: string;
  about: string;
  /** An object's fields, in the order the docs list them. */
  fields?: Readonly<Record<string, ScriptFactNode>>;
  /** An array's elements. */
  items?: ScriptFactNode;
}

interface Leaf {
  type: string;
  about: string;
}

/**
 * The description `T` needs: an object lists every one of its keys (optional ones too), an array
 * describes its elements, and a scalar or a free-form record (`values`) is a leaf.
 */
type ShapeOf<T> = [NonNullable<T>] extends [readonly (infer E)[]]
  ? Leaf & { items: ShapeOf<E> }
  : [NonNullable<T>] extends [string | number | boolean]
    ? Leaf
    : string extends keyof NonNullable<T>
      ? Leaf
      : Leaf & { fields: { [K in keyof NonNullable<T>]-?: ShapeOf<NonNullable<T>[K]> } };

const STRING: Leaf = { type: 'string', about: 'A disposition' };

const STREAM = {
  type: 'Stream',
  about: 'A stream of the file',
  fields: {
    index: { type: 'number', about: 'Its index in the file' },
    type: { type: 'string', about: "'video', 'audio', 'subtitle', 'attachment' or 'data'" },
    codec: { type: 'string', about: "The codec ffprobe names: 'hevc', 'aac'" },
    language: { type: 'string | null', about: "ISO 639-2: 'eng'" },
    title: { type: 'string | null', about: 'The track title' },
    default: { type: 'boolean', about: 'Marked as the default track' },
    forced: { type: 'boolean', about: 'Marked as forced' },
    picture: { type: 'boolean', about: 'A cover picture rather than a video' },
    dispositions: { type: 'string[]', about: 'Every disposition set', items: STRING },
    width: { type: 'number | null', about: 'Width in pixels' },
    height: { type: 'number | null', about: 'Height in pixels' },
    profile: { type: 'string | null', about: "The codec profile: 'Main 10'" },
    pixelFormat: { type: 'string | null', about: "'yuv420p10le'" },
    bitDepth: { type: 'number | null', about: 'Bits per sample' },
    hdr: { type: 'string | null', about: "'none', 'hdr10', 'hlg' or 'dolby-vision'" },
    channels: { type: 'number | null', about: 'Audio channels' },
    sampleRate: { type: 'number | null', about: 'Audio sample rate in Hz' },
    bitrateKbps: { type: 'number | null', about: 'Bitrate of the stream' },
    frameRate: { type: 'number | null', about: 'Frames per second' },
    interlaced: { type: 'boolean', about: 'Interlaced video' },
  },
} satisfies ShapeOf<ScriptStreamFacts>;

const STREAMS = (about: string) => ({ type: 'Stream[]', about, items: STREAM });

/** The facts as the editor completes them (docs/script-node.md, "Facts"). */
export const SCRIPT_FACTS_SHAPE: ScriptFactNode = {
  type: 'Facts',
  about: 'Read-only facts about the file, version 1',
  fields: {
    version: { type: 'number', about: 'The facts version (1)' },
    file: {
      type: 'object',
      about: 'The file',
      fields: {
        path: { type: 'string', about: 'The full path' },
        name: { type: 'string', about: 'The file name with its extension' },
        extension: { type: 'string', about: "Lower case, no dot: 'mkv'" },
        folder: { type: 'string', about: 'The folder the file is in' },
        sizeBytes: { type: 'number', about: 'Size in bytes' },
        modified: { type: 'string', about: 'Modification time, ISO 8601 UTC' },
      },
    },
    library: {
      type: 'object | null',
      about: 'The library the file is in; null outside any',
      fields: {
        id: { type: 'string', about: 'The library id' },
        name: { type: 'string', about: 'The library name' },
      },
    },
    container: { type: 'string', about: "The container ffprobe names: 'matroska,webm'" },
    durationSeconds: { type: 'number', about: 'Duration in seconds' },
    bitrateKbps: { type: 'number | null', about: 'Overall bitrate' },
    streams: STREAMS('Every stream, in file order'),
    video: STREAMS('Video streams, cover pictures left out'),
    audio: STREAMS('Audio streams'),
    subtitles: STREAMS('Subtitle streams'),
    steps: {
      type: 'Step[]',
      about: 'Each step the file took before this one, oldest first',
      items: {
        type: 'Step',
        about: 'A step the file took',
        fields: {
          node: { type: 'string', about: 'The node id' },
          title: { type: 'string', about: 'The node title' },
          output: { type: 'string | null', about: 'The output the file left by' },
          values: { type: 'object', about: 'A Script step’s values, by id' },
        },
      },
    },
    now: { type: 'string', about: 'When the run started, ISO 8601 UTC' },
  },
} satisfies ShapeOf<ScriptFacts>;

/** The node a path of field names and array indexes (`['audio', 0, 'language']`) reaches, if any. */
export function scriptFactAt(path: ReadonlyArray<string | number>): ScriptFactNode | null {
  let node: ScriptFactNode | undefined = SCRIPT_FACTS_SHAPE;
  for (const step of path) {
    if (node === undefined) return null;
    node =
      typeof step === 'number'
        ? node.items
        : node.fields !== undefined && Object.hasOwn(node.fields, step)
          ? node.fields[step]
          : undefined;
  }
  return node ?? null;
}
