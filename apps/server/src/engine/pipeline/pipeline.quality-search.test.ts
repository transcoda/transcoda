// Encode video's VMAF mode: before the encode, samples are encoded at a few qualities with the
// real encoder (faked exec) and scored with the scoring ffmpeg (faked: the score follows the
// quality the samples were encoded at); the encode runs at the quality found.
import { beforeEach, describe, expect, it } from 'vitest';
import { findJobResult } from '../../db/repos/jobs/jobs.ts';
import { edge, mainGraph, node } from '../../workflows/testing.ts';
import { probeOf } from '../testing/builders.ts';
import {
  execCalls,
  fake,
  file,
  queue,
  row,
  settled,
  setup,
  spawner,
  t,
  until,
  vmafCaps,
  workflow,
} from './testing.ts';

const vmafMode = (extra: Record<string, unknown> = {}) =>
  workflow(
    mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ev', 'core:encode-video', {
          codec: 'h264',
          encoder: 'libx264',
          skipIf: 'never',
          rateControl: 'vmaf',
          targetVmaf: 95,
          neverIncreaseBitrate: false,
          ...extra,
        }),
        node('ro', 'core:replace-original'),
      ],
      [edge('in', 'ev'), edge('ev', 'ro')],
    ),
  );

/** The sample encodes: the main ffmpeg run through exec with a seek on the source. */
const sampleRuns = () => execCalls.filter((c) => c[0] === 'ffmpeg' && c.includes('-ss'));
const scoringRuns = () => execCalls.filter((c) => c[0] === 'ffmpeg-vmaf');
const crfOf = (args: readonly string[]) => Number(args[args.indexOf('-crf:0') + 1]);

describe('pipeline: Encode video VMAF mode', () => {
  /** The score of a quality: 110 - crf, so crf 15 is the highest that reaches 95. */
  let scoreOf: (crf: number) => number = (crf) => 110 - crf;
  beforeEach(async () => {
    await setup({ capabilities: { ...vmafCaps } });
    fake.sourceProbe = probeOf(
      [
        { type: 'video', codec: 'hevc', default: true, width: 1920, height: 1080 },
        { type: 'audio', codec: 'aac', language: 'eng', default: true },
      ],
      { sizeBytes: 1000 },
    );
    scoreOf = (crf) => 110 - crf;
    fake.execHook = async (f) => {
      if (f !== 'ffmpeg-vmaf') return null;
      const crf = crfOf(sampleRuns().at(-1) ?? []);
      return { stdout: '', stderr: `[Parsed_libvmaf_2 @ 0x1] VMAF score: ${scoreOf(crf)}\n` };
    };
  });

  it('searches on samples, then encodes at the highest crf that reaches the target', async () => {
    const id = await queue(file(), vmafMode());
    await t.deps.engine.start();
    await until('the encode', () => spawner.calls.length >= 1);
    // Tries: 22 (88, missed), 15 (95, reached), 16 (94, missed): 15 it is.
    const samples = sampleRuns();
    expect(samples).toHaveLength(15);
    expect([...new Set(samples.map(crfOf))]).toEqual([22, 15, 16]);
    // Five 6-second samples spread over the 60-second file, the video alone, into Matroska.
    const first = samples[0] ?? [];
    expect(first.join(' ')).toContain('-ss 3.000 -t 6.000 -i');
    expect(first.join(' ')).toContain('-map 0:0 ');
    expect(first).not.toContain('0:1');
    expect(first.at(-1)).toMatch(/quality-sample-0\.mkv$/);
    // Each sample is scored from its own start against the source seeked to it.
    const scored = scoringRuns();
    expect(scored).toHaveLength(15);
    expect(scored[0]?.join(' ')).toMatch(
      /-t 6\.000 -i \S+quality-sample-0\.mkv -ss 3\.000 -t 6\.000 -i /,
    );
    const encode = spawner.calls[0]?.args ?? [];
    expect(crfOf(encode)).toBe(15);
    expect(row(id).progress?.measure).toBeUndefined();
    await spawner.complete({ bytes: 600 });
    const done = await settled(id);
    expect(done.state).toBe('done');
    const result = findJobResult(t.db, id);
    expect(result?.command).toContain('-crf:0 15');
    const video = result?.plan?.streams.find((s) => s.type === 'video');
    expect(video?.note).toContain('libx264 crf 15');
    expect(video?.note).toContain('quality chosen for VMAF 95');
    expect(video?.note).toContain(
      'VMAF 95.0 on 5 samples at crf 15 (tried crf 22: 88.0, crf 15: 95.0, crf 16: 94.0)',
    );
    expect(result?.warnings ?? []).toEqual([]);
  });

  it('searches every video stream in VMAF mode, each on its own samples', async () => {
    fake.sourceProbe = probeOf(
      [
        { type: 'video', codec: 'hevc', default: true, width: 1920, height: 1080 },
        { type: 'video', codec: 'hevc', width: 1280, height: 720 },
      ],
      { sizeBytes: 1000 },
    );
    await queue(file(), vmafMode());
    await t.deps.engine.start();
    await until('the encode', () => spawner.calls.length >= 1);
    const samples = sampleRuns();
    expect(samples).toHaveLength(30);
    expect(samples.filter((a) => a.join(' ').includes('-map 0:1 '))).toHaveLength(15);
    const encode = (spawner.calls[0]?.args ?? []).join(' ');
    expect(encode).toContain('-crf:0 15');
    expect(encode).toContain('-crf:1 15');
  });

  it('shows its progress as the quality measure', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    fake.execHook = async (f) => {
      if (f !== 'ffmpeg-vmaf') return null;
      await held;
      return { stdout: '', stderr: 'VMAF score: 99\n' };
    };
    const id = await queue(file(), vmafMode());
    await t.deps.engine.start();
    await until('the quality measure', () => row(id).progress?.measure === 'quality');
    expect(row(id)).toMatchObject({ state: 'encoding', progress: { measure: 'quality' } });
    release();
    await until('the encode', () => spawner.calls.length >= 1);
    await spawner.complete({ bytes: 600 });
    expect((await settled(id)).state).toBe('done');
  });

  it('a target no quality reaches encodes at the best one tried, with a warning', async () => {
    scoreOf = () => 80;
    const id = await queue(file(), vmafMode());
    await t.deps.engine.start();
    await until('the encode', () => spawner.calls.length >= 1);
    // 22 missed by 15: one jump of at most 8 to the floor, 14, which misses too.
    expect([...new Set(sampleRuns().map(crfOf))]).toEqual([22, 14]);
    expect(crfOf(spawner.calls[0]?.args ?? [])).toBe(14);
    await spawner.complete({ bytes: 600 });
    expect((await settled(id)).state).toBe('done');
    expect(findJobResult(t.db, id)?.warnings).toContain(
      'no quality the search tried reached VMAF 95: encoded at crf 14, which scored 80.0 on the samples',
    );
  });

  it('a sample encode that fails is retried once, then fails the job', async () => {
    fake.execHook = async (f, args) => {
      if (f === 'ffmpeg' && args.includes('-ss')) {
        throw Object.assign(new Error('exit 1'), { stderr: 'Error while opening encoder' });
      }
      return null;
    };
    const id = await queue(file(), vmafMode());
    await t.deps.engine.start();
    const failed = await settled(id);
    expect(failed).toMatchObject({ state: 'failed', failureCode: 'encode', attempt: 2 });
    expect(failed.reason).toBe(
      'finding the quality for VMAF 95: encoding a sample at crf 22 failed: Error while opening encoder',
    );
    expect(spawner.calls).toHaveLength(0);
  });

  it('without the scoring ffmpeg the job fails at once, as the workflow check says', async () => {
    const id = await queue(file(), vmafMode());
    // Gone after the job was queued: prepare checks the workflow again.
    t.deps.capabilities().vmaf = { available: false, path: 'ffmpeg-vmaf', error: 'no libvmaf' };
    await t.deps.engine.start();
    const failed = await settled(id);
    expect(failed).toMatchObject({ state: 'failed', failureCode: 'workflow', attempt: 1 });
    expect(failed.reason).toBe('workflow invalid: 1 error(s)');
    expect(sampleRuns()).toHaveLength(0);
  });

  it('a plan-only dry run searches nothing and says the quality is decided while encoding', async () => {
    const id = await queue(file(), vmafMode(), { dryRun: true });
    await t.deps.engine.start();
    const dry = await settled(id);
    expect(dry.state).toBe('dry_run');
    expect(sampleRuns()).toHaveLength(0);
    const video = findJobResult(t.db, id)?.plan?.streams.find((s) => s.type === 'video');
    expect(video?.note).toContain('libx264 vmaf 95');
    expect(video?.note).toContain('quality for VMAF 95 decided while encoding');
  });
});
