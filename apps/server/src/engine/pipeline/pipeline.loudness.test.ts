// Two-pass loudness normalization: Encode audio's normalized track is measured in a pass of its own
// before the encode, and the encode is rendered with what it measured.
import { beforeEach, describe, expect, it } from 'vitest';
import { findJobResult } from '../../db/repos/jobs/jobs.ts';
import { node } from '../../workflows/testing.ts';
import { probeOf } from '../testing/builders.ts';
import {
  caps,
  fake,
  file,
  line,
  queue,
  row,
  settled,
  setup,
  spawner,
  t,
  until,
  workflow,
} from './testing.ts';

/** The end of the measure pass's stderr (ffmpeg 9, `-loglevel info`). */
const MEASURED = [
  '[Parsed_loudnorm_1 @ 0x8aec3cfc0] ',
  '{',
  '\t"input_i" : "-27.61",',
  '\t"input_tp" : "-4.47",',
  '\t"input_lra" : "18.06",',
  '\t"input_thresh" : "-38.20",',
  '\t"output_i" : "-16.31",',
  '\t"output_tp" : "-2.00",',
  '\t"output_lra" : "9.20",',
  '\t"output_thresh" : "-26.80",',
  '\t"normalization_type" : "dynamic",',
  '\t"target_offset" : "0.31"',
  '}',
];
const SILENT = MEASURED.map((l) =>
  /input_(i|tp)"/.test(l) ? l.replace(/"-[\d.]+"/, '"-inf"') : l,
);

const MEASURED_FILTER =
  'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11:measured_I=-27.61:measured_TP=-4.47' +
  ':measured_LRA=18.06:measured_thresh=-38.2:offset=0.31:linear=true,aresample=48000';
const ONE_PASS_FILTER =
  'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11,aresample=48000';

const normalize = () =>
  workflow(
    line(
      node('in', 'core:input-manual'),
      node('ea', 'core:encode-audio', { normalizeLoudness: true }),
      node('ro', 'core:replace-original'),
    ),
  );

const isMeasure = (args: string[]) => args.some((a) => a.endsWith(':print_format=json'));

/** Ends the latest (measure) process: its stderr, then the exit code. */
function endMeasure(lines: string[], code = 0): void {
  for (const l of lines) spawner.emitStderr(l);
  spawner.exit(code);
}

describe('pipeline: loudness normalization', () => {
  beforeEach(async () => {
    await setup({ capabilities: { ...caps, filters: ['pan', 'loudnorm'] } });
    // The output the plan writes: video, the original audio, then the normalized default copy.
    fake.outputProbe = probeOf(
      [
        { type: 'video', codec: 'hevc', default: true },
        { type: 'audio', codec: 'aac', language: 'eng' },
        { type: 'audio', codec: 'aac', language: 'eng', default: true, title: 'Normalized' },
      ],
      { sizeBytes: 1100 },
    );
  });

  it('measures the source track first, then encodes with the measured values', async () => {
    const id = await queue(file(), normalize());
    await t.deps.engine.start();
    await until('the measure pass', () => spawner.calls.length >= 1);
    const measure = spawner.calls[0]?.args ?? [];
    expect(isMeasure(measure)).toBe(true);
    expect(measure.slice(measure.indexOf('-i'))).toEqual([
      '-i',
      file(),
      '-map',
      '0:1',
      '-filter:a',
      'aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-2:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ]);
    // Its progress is the job's, marked as the measure pass.
    spawner.emitProgress({ outTimeSeconds: 15, speed: 50, fps: 0, sizeBytes: null });
    await until('measure progress', () => row(id).progress?.measure === 'loudness');
    expect(row(id)).toMatchObject({
      state: 'encoding',
      progress: { percent: 25, fps: null, measure: 'loudness' },
    });
    endMeasure(MEASURED);

    await until('the encode', () => spawner.calls.length >= 2);
    const encode = spawner.calls[1]?.args ?? [];
    expect(isMeasure(encode)).toBe(false);
    expect(encode).toContain(MEASURED_FILTER);
    expect(row(id).progress?.measure).toBeUndefined();
    await spawner.complete({ bytes: 1100 });

    const done = await settled(id);
    expect(done.state).toBe('done');
    const result = findJobResult(t.db, id);
    // The command recorded is the one that ran: with the measured values.
    expect(result?.command).toContain(MEASURED_FILTER);
    const copy = result?.plan?.streams.find((s) => s.index === 1 && s.note.startsWith('added'));
    expect(copy?.note).toMatch(/loudness normalized to -16 LUFS/);
  });

  it('a track too quiet to measure is normalized in one pass, with a warning', async () => {
    const id = await queue(file(), normalize());
    await t.deps.engine.start();
    await until('the measure pass', () => spawner.calls.length >= 1);
    endMeasure(SILENT);
    await until('the encode', () => spawner.calls.length >= 2);
    expect(spawner.calls[1]?.args).toContain(ONE_PASS_FILTER);
    await spawner.complete({ bytes: 1100 });
    const done = await settled(id);
    expect(done.state).toBe('done');
    expect(findJobResult(t.db, id)?.warnings).toContain(
      'audio #1 is too quiet to measure its loudness; normalized in one pass',
    );
  });

  it('a measure pass that fails is retried once, then fails the job', async () => {
    const id = await queue(file(), normalize());
    await t.deps.engine.start();
    await until('the measure pass', () => spawner.calls.length >= 1);
    endMeasure(['[aac @ 0x1] Error: something broke'], 1);
    await until('the second attempt', () => spawner.calls.length >= 2);
    expect(isMeasure(spawner.calls[1]?.args ?? [])).toBe(true);
    endMeasure([], 1);
    const failed = await settled(id);
    expect(failed).toMatchObject({ state: 'failed', failureCode: 'encode', attempt: 2 });
    expect(failed.reason).toMatch(/^measuring the loudness of audio #1 failed: ffmpeg exited 1/);
  });

  it('a measure pass that prints no result fails like one that exits', async () => {
    const id = await queue(file(), normalize());
    await t.deps.engine.start();
    await until('the measure pass', () => spawner.calls.length >= 1);
    endMeasure([]);
    await until('the second attempt', () => spawner.calls.length >= 2);
    endMeasure([]);
    const failed = await settled(id);
    expect(failed.reason).toBe('measuring the loudness of audio #1: loudnorm printed no result');
  });

  it('a plan-only dry run measures nothing and shows loudnorm in one pass', async () => {
    const id = await queue(file(), normalize(), { dryRun: true });
    await t.deps.engine.start();
    const dry = await settled(id);
    expect(dry.state).toBe('dry_run');
    expect(spawner.calls).toHaveLength(0);
    const result = findJobResult(t.db, id);
    expect(result?.command).toContain(ONE_PASS_FILTER);
    expect(result?.plan?.streams.filter((s) => s.type === 'audio')).toMatchObject([
      { index: 1, action: 'keep', default: { before: true, after: false } },
      {
        index: 1,
        action: 'convert',
        title: 'Normalized',
        default: { before: false, after: true },
        note: expect.stringMatching(/^added: .*loudness normalized to -16 LUFS/),
      },
    ]);
  });
});
