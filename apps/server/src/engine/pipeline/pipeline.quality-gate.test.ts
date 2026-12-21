// Quality gates: the result scored with the scoring ffmpeg (faked here: it prints a VMAF score),
// Yes and No, a test encode that scores its own output, nothing to score, and a scorer that fails.
import { stat } from 'node:fs/promises';
import type { WorkflowGraph } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findJobResult, listTrace } from '../../db/repos/jobs/jobs.ts';
import { edge, mainGraph, node } from '../../workflows/testing.ts';
import { probeOf } from '../testing/builders.ts';
import {
  execCalls,
  fake,
  file,
  queue,
  row,
  runOnce,
  settled,
  setup,
  spawner,
  t,
  toH264,
  until,
  vmafCaps,
  workflow,
} from './testing.ts';

const PASS_URL = 'https://hooks.example.com/pass';
const ELSE_URL = 'https://hooks.example.com/else';
const hook = (id: string, url: string) => node(id, 'core:notify-webhook', { url, method: 'POST' });

/** in → encode → quality gate; Yes → `pass`, No → `no` (each a chain). */
function qualityGated(
  settings: Parameters<typeof node>[2],
  pass: ReturnType<typeof node>[],
  no: ReturnType<typeof node>[],
  encode = toH264(),
): WorkflowGraph {
  const gate = node('qg', 'core:quality-gate', settings);
  const chain = (list: ReturnType<typeof node>[], port: string) =>
    list.map((n, i) =>
      edge(
        i === 0 ? 'qg' : (list[i - 1] as { id: string }).id,
        n.id,
        i === 0 ? { from: port } : {},
      ),
    );
  return mainGraph(
    [node('in', 'core:input-manual'), encode, gate, ...pass, ...no],
    [edge('in', 'ev'), edge('ev', 'qg'), ...chain(pass, 'pass'), ...chain(no, 'else')],
  );
}

/** The scoring runs: every exec call of the scoring ffmpeg. */
const scoringRuns = () => execCalls.filter((c) => c[0] === 'ffmpeg-vmaf');

describe('pipeline: quality gate', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let score: number | Error = 95;
  beforeEach(async () => {
    fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    await t.deps.engine.stop();
    await setup({ capabilities: vmafCaps });
    fake.outputProbe = probeOf(
      [
        { type: 'video', codec: 'h264', default: true, width: 1920, height: 800 },
        { type: 'audio', codec: 'aac', language: 'eng', default: true },
      ],
      { sizeBytes: 600 },
    );
    score = 95;
    fake.execHook = async (f) => {
      if (f !== 'ffmpeg-vmaf') return null;
      if (score instanceof Error) throw score;
      return { stdout: '', stderr: `[Parsed_libvmaf_2 @ 0x1] VMAF score: ${score}\n` };
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const calledUrls = () => fetchMock.mock.calls.map((c) => String((c as unknown[])[0]));
  const gateEntries = (id: string) =>
    listTrace(t.db, id).filter((e) => e.nodeId === 'qg' && e.phase === 'finish');

  it('Yes: a result that scores high enough is written, with the score on the trace', async () => {
    const wf = workflow(
      qualityGated(
        { minVmaf: 93 },
        [node('ro', 'core:replace-original'), hook('pn', PASS_URL)],
        [hook('en', ELSE_URL)],
      ),
    );
    const id = await queue(file(), wf);
    const job = await runOnce(id, 600);
    expect(job.state).toBe('done');
    expect(calledUrls()).toEqual([PASS_URL]);
    // Six sampled 4-second parts of the 60-second result, each its own run, both inputs seeked.
    const runs = scoringRuns();
    expect(runs).toHaveLength(6);
    expect(runs[0]?.join(' ')).toMatch(/-ss 3\.000 -t 4\.000 -i \S+ -ss 3\.000 -t 4\.000 -i \S+/);
    expect(runs[0]?.join(' ')).toContain('scale=w=1920:h=800:flags=bicubic');
    const decision = gateEntries(id).at(-1);
    expect(decision).toMatchObject({
      port: 'pass',
      reason: 'Quality gate: VMAF 95.0, at least 93 → yes',
      findings: { minVmaf: 93, measure: 'sampled', vmaf: 95, vmafModel: 'vmaf_v0.6.1' },
    });
    expect(typeof decision?.findings.seconds).toBe('number');
  });

  it('an upscale is scored by round trip, with the NEG model and its own minimum', async () => {
    fake.sourceProbe = probeOf(
      [
        { type: 'video', codec: 'hevc', default: true, width: 720, height: 480 },
        { type: 'audio', codec: 'aac', language: 'eng', default: true },
      ],
      { sizeBytes: 1000 },
    );
    fake.outputProbe = probeOf(
      [
        { type: 'video', codec: 'h264', default: true, width: 1440, height: 1080 },
        { type: 'audio', codec: 'aac', language: 'eng', default: true },
      ],
      { sizeBytes: 600 },
    );
    score = 91.5;
    const wf = workflow(
      qualityGated({ minVmaf: 93 }, [node('ro', 'core:replace-original')], [hook('en', ELSE_URL)]),
    );
    const id = await queue(file(), wf);
    const job = await runOnce(id, 600);
    // Below the direct minimum (93), above the upscale one (90 by default).
    expect(job.state).toBe('done');
    const run = scoringRuns()[0]?.join(' ') ?? '';
    expect(run).toContain('scale=w=720:h=480:flags=lanczos,setsar=1');
    expect(run).toContain('libvmaf=model=version=vmaf_v0.6.1neg');
    expect(gateEntries(id).at(-1)).toMatchObject({
      port: 'pass',
      reason: 'Quality gate: VMAF (round trip) 91.5, at least 90 → yes',
      findings: { minVmaf: 90, vmaf: 91.5, vmafModel: 'vmaf_v0.6.1neg', mode: 'roundtrip' },
    });
  });

  it('an upscale below its minimum keeps the original', async () => {
    fake.sourceProbe = probeOf([
      { type: 'video', codec: 'hevc', default: true, width: 720, height: 480 },
    ]);
    fake.outputProbe = probeOf(
      [{ type: 'video', codec: 'h264', default: true, width: 1440, height: 1080 }],
      { sizeBytes: 600 },
    );
    score = 84.8;
    const wf = workflow(
      qualityGated({ minVmafUpscaled: 88 }, [node('ro', 'core:replace-original')], []),
    );
    const id = await queue(file(), wf);
    expect(await runOnce(id, 600)).toMatchObject({
      state: 'kept_original',
      reason: 'VMAF (round trip) 84.8, below 88',
    });
  });

  it('No: a result that scores too low keeps the original and runs only the No steps', async () => {
    score = 81.26;
    const wf = workflow(
      qualityGated(
        { minVmaf: 93, measure: 'full' },
        [node('ro', 'core:replace-original'), hook('pn', PASS_URL)],
        [hook('en', ELSE_URL)],
      ),
    );
    const id = await queue(file(), wf);
    const job = await runOnce(id, 600);
    expect(job).toMatchObject({ state: 'kept_original', reason: 'VMAF 81.3, below 93' });
    expect(calledUrls()).toEqual([ELSE_URL]);
    expect(scoringRuns()).toHaveLength(1);
    expect(scoringRuns()[0]).not.toContain('-ss');
    expect(findJobResult(t.db, id)).toMatchObject({ outcome: 'kept_original', afterBytes: 600 });
    expect((await stat(file())).size).toBe(1000);
    expect(gateEntries(id).at(-1)).toMatchObject({
      port: 'else',
      reason: 'Quality gate: VMAF 81.3, below 93 → no',
      findings: { minVmaf: 93, measure: 'full', vmaf: 81.26 },
    });
    // The job's walk took No: the steps after it are the No side's.
    expect(row(id).walkPath?.map((s) => s.nodeId)).toEqual(expect.arrayContaining(['qg', 'en']));
  });

  it('a test encode scores its own output and says what a real run would do', async () => {
    score = 70;
    const wf = workflow(qualityGated({ minVmaf: 93 }, [node('ro', 'core:replace-original')], []));
    const id = await queue(file(), wf, { dryRun: true, testEncode: true });
    const job = await runOnce(id, 600);
    expect(job).toMatchObject({ state: 'kept_original', reason: 'VMAF 70.0, below 93' });
    expect(scoringRuns()).toHaveLength(6);
    expect((await stat(file())).size).toBe(1000);
  });

  it('a copied video has nothing to score: Yes without running the scorer', async () => {
    // Only the audio is encoded: the video is copied as it is.
    const copy = node('ev', 'core:encode-audio', {
      mode: 'reencode',
      codec: 'aac',
      bitrateKbps: 96,
    });
    const wf = workflow(
      qualityGated({ minVmaf: 99 }, [node('ro', 'core:replace-original')], [], copy),
    );
    fake.outputProbe = probeOf(
      [
        { type: 'video', codec: 'hevc', default: true, width: 1920, height: 800 },
        { type: 'audio', codec: 'aac', language: 'eng', default: true },
      ],
      { sizeBytes: 600 },
    );
    const id = await queue(file(), wf);
    const job = await runOnce(id, 600);
    expect(job.state).toBe('done');
    expect(scoringRuns()).toEqual([]);
    expect(gateEntries(id).at(-1)).toMatchObject({
      port: 'pass',
      reason: 'Quality gate: the video is copied as it is, not encoded, nothing to score → yes',
      findings: { nothingToMeasure: true },
    });
  });

  it('a scorer that fails fails the job (retried once), never letting the result through', async () => {
    score = Object.assign(new Error('Command failed'), { stderr: 'Conversion failed!\n' });
    const wf = workflow(qualityGated({ minVmaf: 93 }, [node('ro', 'core:replace-original')], []));
    const id = await queue(file(), wf);
    await t.deps.engine.start();
    await until('spawn', () => spawner.calls.length === 1);
    await spawner.complete({ bytes: 600 });
    await until('second spawn', () => spawner.calls.length === 2);
    await spawner.complete({ bytes: 600 });
    const job = await settled(id);
    expect(job).toMatchObject({ state: 'failed', failureCode: 'verify', attempt: 2 });
    expect(job.reason).toMatch(/^quality gate: VMAF scoring failed: Conversion failed!/);
    expect((await stat(file())).size).toBe(1000);
  });
});
