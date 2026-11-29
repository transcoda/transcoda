// Test support for the likely-savings estimate: a seeded database with a library's files and
// measured results, an encoding workflow, and the deps the estimate runs with.
import type { ProbeResult } from '@transcoda/sdk';
import type { JsonValue, ProbeStream, WorkflowGraph } from '@transcoda/shared';
import type { Database } from '../../db/open.ts';
import { upsertFile } from '../../db/repos/files.ts';
import { insertJobResult, setJobProbe } from '../../db/repos/jobs/jobs.ts';
import { insertTestJob, now, result } from '../../db/repos/jobs/testing.ts';
import { createCoreRegistry, type NodeRegistry } from '../../nodes/registry.ts';
import { chain, node } from '../../workflows/testing.ts';
import { renderArgs, renderCommandLine } from '../model/model.ts';
import { capsOf, probeOf } from '../testing/builders.ts';
import { walk } from '../walk/walk.ts';
import type { EstimateInput, SavingsDeps } from './savings.ts';

export const CAPS = capsOf(['libx265', 'libx264', 'aac']);

/**
 * in → Encode video (HEVC with libx265 at `quality`, sources already HEVC skipped, capped at the
 * source's bitrate with `neverIncreaseBitrate`) → replace.
 */
export function encodeGraph(
  extra: { quality?: number; gate?: number; neverIncreaseBitrate?: boolean } = {},
): WorkflowGraph {
  return chain(
    'workflow',
    node('in', 'core:input-manual'),
    node('ev', 'core:encode-video', {
      codec: 'hevc',
      encoder: 'libx265',
      quality: extra.quality ?? 24,
      ...(extra.neverIncreaseBitrate ? { neverIncreaseBitrate: true } : {}),
    }),
    ...(extra.gate === undefined
      ? []
      : [node('sg', 'core:size-gate', { minSavingPercent: extra.gate })]),
    node('ro', 'core:replace-original'),
  );
}

export function deps(db: Database, registry: NodeRegistry = createCoreRegistry()): SavingsDeps {
  return {
    db,
    registry,
    workflows: {
      loadForRun: () => ({ kind: 'missing' }),
      resolvePinnedChild: () => null,
    },
    capabilities: () => CAPS,
    now: () => now,
    log: { info() {}, warn() {}, error() {} },
  };
}

export function input(graph: WorkflowGraph, libraryId = 'l1'): EstimateInput {
  return { libraryId, workflowId: 'w1', version: 1, graph };
}

export const h264 = (width = 1920, height = 1080): Partial<ProbeStream>[] => [
  { type: 'video', codec: 'h264', width, height },
  { type: 'audio', codec: 'aac', language: 'eng' },
];

let n = 0;

/**
 * A listed file of l1 (it has a job), read as `streams` (null: never read); its fingerprint key.
 * `probe` replaces the stored probe as it is.
 */
export function addFile(
  db: Database,
  streams: Partial<ProbeStream>[] | null,
  size: number,
  o: { probe?: unknown; raw?: unknown } = {},
): string {
  n += 1;
  const row = upsertFile(
    db,
    {
      libraryId: 'l1',
      path: `/media/tv/f${n}.mkv`,
      fingerprint: { sizeBytes: size, mtimeMs: 1, ino: n, dev: 1, nlink: 1 },
      lastProbe: (o.probe ??
        (streams ? { ...probeOf(streams), raw: o.raw ?? {} } : null)) as JsonValue,
    },
    now,
  );
  insertTestJob(db, `f${n}`, { fileId: row.id, path: row.path, state: 'dry_run' });
  return row.fingerprint;
}

/** The ffmpeg command line a real job of `graph` would run on a file read as `probe`. */
export async function commandFor(graph: WorkflowGraph, probe: ProbeResult): Promise<string> {
  const built = await walk(
    {
      registry: createCoreRegistry(),
      resolveChild: () => null,
      now: () => now,
      onTrace: () => {},
      capabilities: CAPS,
      log: () => {},
    },
    { graph, probe, file: { path: '/media/x.mkv', sizeBytes: 1, mtime: '', nlink: 1 }, attempt: 1 },
  );
  if (built.kind !== 'built') throw new Error(`walk failed: ${built.reason}`);
  const args = renderArgs({ model: built.model, input: '/media/x.mkv', output: '/tc/j/out.mkv' });
  return renderCommandLine('/usr/bin/ffmpeg', args);
}

/** An ffprobe-like `raw` of about 8 kB, as a real file's stored probe carries. */
export function rawOf(streams: number): unknown {
  return {
    streams: Array.from({ length: streams }, (_, i) => ({
      index: i,
      codec_name: 'hevc',
      codec_long_name: 'H.265 / HEVC (High Efficiency Video Coding)',
      profile: 'Main 10',
      codec_type: i === 0 ? 'video' : 'audio',
      codec_tag_string: '[0][0][0][0]',
      disposition: { default: 1, dub: 0, original: 0, comment: 0, lyrics: 0, karaoke: 0 },
      tags: {
        language: 'eng',
        BPS: '2345678',
        DURATION: '00:42:13.000000000',
        NUMBER_OF_FRAMES: '60000',
        NUMBER_OF_BYTES: '987654321',
        _STATISTICS_WRITING_APP: 'mkvmerge v80.0 64-bit',
        _STATISTICS_TAGS: 'BPS DURATION NUMBER_OF_FRAMES NUMBER_OF_BYTES',
      },
    })),
    format: { filename: '/media/tv/x.mkv', nb_streams: streams, tags: { title: 'x'.repeat(200) } },
  };
}

let m = 0;

/**
 * A measured result of another file (not in the library's listing: its job has no file): an
 * encode of a source read as `streams` by `graph`, `before` → `after` bytes.
 */
export async function addMeasured(
  db: Database,
  graph: WorkflowGraph,
  streams: Partial<ProbeStream>[],
  before: number,
  after: number,
  o: { outcome?: 'done' | 'kept_original'; reason?: string; command?: string } = {},
): Promise<void> {
  m += 1;
  const id = `m${m}`;
  const probe = probeOf(streams);
  insertTestJob(db, id, {
    path: `/media/old/m${m}.mkv`,
    state: o.outcome ?? 'done',
    ...(o.reason === undefined ? {} : { reason: o.reason }),
  });
  setJobProbe(db, id, probe as unknown as JsonValue);
  insertJobResult(
    db,
    result(id, {
      fingerprint: `old-${m}`,
      outcome: o.outcome ?? 'done',
      beforeBytes: before,
      afterBytes: after,
      command: o.command ?? (await commandFor(graph, probe)),
    }),
  );
}
