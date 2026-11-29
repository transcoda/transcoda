import { defineNode } from '@transcoda/sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Database } from '../../db/open.ts';
import { insertJobResult } from '../../db/repos/jobs/jobs.ts';
import { insertTestJob, result, seededDb } from '../../db/repos/jobs/testing.ts';
import { filePort } from '../../nodes/core/common.ts';
import { createCoreRegistry, NodeRegistry } from '../../nodes/registry.ts';
import { nodeFsOps } from '../../platform/fs-ops.ts';
import { chain, edge, node } from '../../workflows/testing.ts';
import { estimateSavings, type SavingsDeps, SavingsService } from './savings.ts';
import { addFile, addMeasured, deps, encodeGraph, h264, input } from './testing.ts';

let db: Database;

beforeEach(() => {
  db = seededDb();
});

const run = (graph = encodeGraph(), d: SavingsDeps = deps(db)) =>
  estimateSavings(d, input(graph), new AbortController().signal, () => {});

/** Five measured 1080p H.264 → HEVC results at these output/source ratios (of 1000 bytes). */
async function measured(ratios: number[], graph = encodeGraph()) {
  for (const r of ratios) await addMeasured(db, graph, h264(), 1000, Math.round(r * 1000));
}

describe('estimateSavings', () => {
  it('puts every listed file in one count, and estimates the files it would encode', async () => {
    await measured([0.3, 0.4, 0.5, 0.6, 0.7]);
    addFile(db, h264(), 10_000);
    addFile(db, h264(), 20_000);
    addFile(db, [{ type: 'video', codec: 'hevc', width: 1920, height: 1080 }], 5000);
    addFile(db, null, 700);
    const r = await run();
    expect(r.files).toEqual({ files: 4, bytes: 35_700 });
    expect(r.unread).toEqual({ files: 1, bytes: 700 });
    // Encode video skips a source already in the target codec: nothing to replace.
    expect(r.noReplace).toEqual({ files: 1, bytes: 5000 });
    expect(r.encode).toEqual({ files: 2, bytes: 30_000 });
    expect(r.estimated).toEqual(r.encode);
    // The middle half of the ratios: 0.4 to 0.6, so it saves 40% to 60% of 30,000 bytes.
    expect(r.saving).toEqual({ low: 12_000, middle: 15_000, high: 18_000 });
    expect(r.classes).toEqual([
      expect.objectContaining({
        sourceCodec: 'h264',
        resolution: '1080p',
        encoder: 'libx265',
        results: 5,
        ratio: { low: 0.4, middle: 0.5, high: 0.6 },
        files: 2,
        bytes: 30_000,
        saving: { low: 12_000, middle: 15_000, high: 18_000 },
      }),
    ]);
    expect(r.classes[0]?.settings).toContain('crf 24');
    expect(r.measured).toBe(5);
  });

  it('says "not enough results" for a class below the floor, and never guesses', async () => {
    await measured([0.3, 0.4, 0.5, 0.6]);
    // Plenty of results, but for another source class (720p) and other settings (crf 28).
    await measured(
      [0.5, 0.5, 0.5, 0.5, 0.5].map((x) => x),
      encodeGraph({ quality: 28 }),
    );
    for (let i = 0; i < 5; i++) {
      await addMeasured(db, encodeGraph(), h264(1280, 720), 1000, 500);
    }
    addFile(db, h264(), 10_000);
    const r = await run();
    expect(r.encode.files).toBe(1);
    expect(r.estimated.files).toBe(0);
    expect(r.saving).toBeNull();
    expect(r.classes).toEqual([
      expect.objectContaining({ resolution: '1080p', results: 4, ratio: null, saving: null }),
    ]);
  });

  it('applies a size gate: a ratio that saves less than its minimum saves nothing', async () => {
    const graph = encodeGraph({ gate: 50 });
    await measured([0.3, 0.4, 0.5, 0.6, 0.7], graph);
    addFile(db, h264(), 10_000);
    const r = await run(graph);
    // At 0.6 the gate keeps the original (40% < 50%); at 0.5 it just passes; at 0.4 it saves 60%.
    expect(r.saving).toEqual({ low: 0, middle: 5000, high: 6000 });
  });

  it('puts files capped at their own source bitrate in one kind (Never increase bitrate)', async () => {
    const graph = encodeGraph({ neverIncreaseBitrate: true });
    const at = (kbps: number) =>
      h264().map((s) => (s.type === 'video' ? { ...s, bitrateKbps: kbps } : s));
    // Every source has a bitrate of its own, so every command carries a cap of its own.
    for (const [i, r] of [0.3, 0.4, 0.5, 0.6, 0.7].entries()) {
      await addMeasured(db, graph, at(6000 + i * 1000), 1000, Math.round(r * 1000));
    }
    for (const kbps of [4000, 5500, 9000]) addFile(db, at(kbps), 10_000);
    const r = await run(graph);
    expect(r.encode.files).toBe(3);
    expect(r.classes).toEqual([expect.objectContaining({ results: 5, files: 3 })]);
    expect(r.classes[0]?.settings).not.toContainEqual(expect.stringMatching(/^maxrate/));
    expect(r.estimated.files).toBe(3);
  });

  it('leaves out measured results that wrote the track changes only', async () => {
    await measured([0.4, 0.4, 0.4, 0.4]);
    await addMeasured(db, encodeGraph(), h264(), 1000, 990, {
      reason: 'saved only 1.0%, below 20% → wrote track changes without re-encoding',
    });
    addFile(db, h264(), 10_000);
    expect((await run()).classes[0]?.results).toBe(4);
  });

  it('counts a gate-kept result: its encode was measured all the same', async () => {
    await measured([0.4, 0.4, 0.4, 0.4]);
    await addMeasured(db, encodeGraph(), h264(), 1000, 950, {
      outcome: 'kept_original',
      reason: 'saved only 5.0%, below 20%',
    });
    addFile(db, h264(), 10_000);
    expect((await run()).classes[0]?.results).toBe(5);
  });

  it('does not count a file the workflow already ended on', async () => {
    await measured([0.4, 0.4, 0.4, 0.4, 0.4]);
    const key = addFile(db, h264(), 10_000);
    insertTestJob(db, 'f-old', { state: 'kept_original' });
    insertJobResult(db, result('f-old', { fingerprint: key, outcome: 'kept_original' }));
    const r = await run();
    expect(r.alreadyProcessed).toEqual({ files: 1, bytes: 10_000 });
    expect(r.encode.files).toBe(0);
  });

  it('counts a replace without a video encode as tracks only, not estimated', async () => {
    const graph = chain(
      'workflow',
      node('in', 'core:input-manual'),
      node('kl', 'core:keep-languages', { languages: ['en'] }),
      node('ro', 'core:replace-original'),
    );
    addFile(db, [...h264(), { type: 'audio', codec: 'aac', language: 'fre' }], 10_000);
    const r = await run(graph);
    expect(r.tracksOnly).toEqual({ files: 1, bytes: 10_000 });
    expect(r.saving).toBeNull();
  });

  it('cannot tell past a plugin step that decides, and says why', async () => {
    const pluginCondition = defineNode({
      type: 'acme:is-wanted',
      version: 1,
      kind: 'condition',
      title: 'Is wanted',
      description: 'd',
      icon: 'x',
      inputs: [filePort],
      outputs: [{ id: 'file', label: 'Yes', type: 'file' }],
      settings: z.object({}),
      async decide() {
        throw new Error('a plugin hook must not run in an estimate');
      },
    });
    const registry = new NodeRegistry([
      ...createCoreRegistry().list(),
      { def: pluginCondition, source: { kind: 'plugin', name: 'acme', version: '1.0.0' } },
    ]);
    const graph = chain(
      'workflow',
      node('in', 'core:input-manual'),
      node('w', 'acme:is-wanted'),
      node('ro', 'core:replace-original'),
    );
    addFile(db, h264(), 10_000);
    addFile(db, h264(), 10_000);
    const r = await run(graph, deps(db, registry));
    expect(r.unknown.files).toBe(2);
    expect(r.unknownReasons).toEqual([
      { reason: "Is wanted can't run: plugin steps are not run for an estimate", files: 2 },
    ]);
  });

  it('does not run a plugin finish step, which changes no size', async () => {
    const notify = defineNode({
      type: 'acme:tell',
      version: 1,
      kind: 'finish',
      finishPhase: 'notify',
      title: 'Tell',
      description: 'd',
      icon: 'x',
      inputs: [filePort],
      outputs: [],
      settings: z.object({}),
      async finish() {
        throw new Error('a plugin hook must not run in an estimate');
      },
    });
    const registry = new NodeRegistry([
      ...createCoreRegistry().list(),
      { def: notify, source: { kind: 'plugin', name: 'acme', version: '1.0.0' } },
    ]);
    await measured([0.4, 0.4, 0.4, 0.4, 0.4]);
    const graph = encodeGraph();
    graph.nodes.push(node('t', 'acme:tell'));
    graph.edges.push(edge('ro', 't'));
    addFile(db, h264(), 10_000);
    const r = await run(graph, deps(db, registry));
    expect(r.unknownReasons).toEqual([]);
    expect(r.estimated.files).toBe(1);
  });

  it('reads nothing from disk: Embed subtitles finds no subtitle files', async () => {
    await measured([0.4, 0.4, 0.4, 0.4, 0.4]);
    const graph = chain(
      'workflow',
      node('in', 'core:input-manual'),
      node('es', 'core:embed-sidecar-subtitles'),
      node('ev', 'core:encode-video', { codec: 'hevc', encoder: 'libx265', quality: 24 }),
      node('ro', 'core:replace-original'),
    );
    // The file's folder does not exist: a real look for sidecars would fail the walk.
    addFile(db, h264(), 10_000);
    const r = await run(graph);
    expect(r.unknownReasons).toEqual([]);
    expect(r.encode.files).toBe(1);
  });

  it('reads nothing from disk: Extract subtitles finds no file in the way', async () => {
    await measured([0.4, 0.4, 0.4, 0.4, 0.4]);
    const exists = vi.spyOn(nodeFsOps, 'exists');
    const graph = chain(
      'workflow',
      node('in', 'core:input-manual'),
      node('xs', 'core:extract-subtitles'),
      node('ev', 'core:encode-video', { codec: 'hevc', encoder: 'libx265', quality: 24 }),
      node('ro', 'core:replace-original'),
    );
    addFile(db, [...h264(), { type: 'subtitle', codec: 'subrip', language: 'eng' }], 10_000);
    const r = await run(graph);
    expect(exists).not.toHaveBeenCalled();
    exists.mockRestore();
    expect(r.unknownReasons).toEqual([]);
    expect(r.encode.files).toBe(1);
  });

  it('stops between files when canceled', async () => {
    for (let i = 0; i < 50; i++) addFile(db, h264(), 1000);
    const abort = new AbortController();
    abort.abort();
    await expect(
      estimateSavings({ ...deps(db), sliceMs: 0 }, input(encodeGraph()), abort.signal, () => {}),
    ).rejects.toThrow();
  });
});

describe('SavingsService', () => {
  const service = () =>
    new SavingsService({
      ...deps(db),
      workflows: {
        loadForRun: () => ({ kind: 'ok', graph: encodeGraph() }) as never,
        resolvePinnedChild: () => null,
      },
    });

  it('runs in the background and keeps the result for the library', async () => {
    await measured([0.4, 0.5, 0.5, 0.5, 0.6]);
    addFile(db, h264(), 10_000);
    const s = service();
    const started = s.start('l1', 'w1');
    expect(started).toMatchObject({ kind: 'ok', estimate: { state: 'running', result: null } });
    expect(s.get('l2')).toBeNull();
    await expect.poll(() => s.get('l1')?.state).toBe('done');
    const done = s.get('l1');
    expect(done?.workflow).toEqual({ id: 'w1', name: 'Shrink', version: 1 });
    expect(done?.progress).toEqual({ done: 1, total: 1 });
    expect(done?.result?.saving?.middle).toBe(5000);
    expect(done?.finishedAt).not.toBeNull();
  });

  it('refuses an unknown workflow', () => {
    expect(service().start('l1', 'nope')).toEqual({ kind: 'not-found' });
  });

  it('cancels a running estimate at once; a new one replaces it', async () => {
    for (let i = 0; i < 200; i++) addFile(db, h264(), 1000);
    const s = service();
    s.start('l1', 'w1');
    expect(s.cancel('l1')).toBe(true);
    expect(s.get('l1')?.state).toBe('canceled');
    expect(s.cancel('l1')).toBe(false);
    s.start('l1', 'w1');
    await expect.poll(() => s.get('l1')?.state).toBe('done');
    expect(s.get('l1')?.result?.files.files).toBe(200);
  });
});
