import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Capabilities } from '@transcoda/contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findJob, findJobResult, updateJob } from '../../db/repos/jobs/jobs.ts';
import { setSetting } from '../../db/repos/settings.ts';
import { findWorker, recordWorkerHello, type WorkerRow } from '../../db/repos/workers.ts';
import { node } from '../../workflows/testing.ts';
import type { HeartbeatBody, Lease } from '../remote/protocol.ts';
import { probeOf } from '../testing/builders.ts';
import {
  caps,
  fake,
  file,
  line,
  queue,
  root,
  row,
  serverLog,
  setProfile,
  settled,
  setup,
  spawner,
  t,
  until,
  workflow,
} from './testing.ts';

const NVENC_DOWN = '[hevc_nvenc @ 0x1] [error] OpenEncodeSessionEx failed: out of memory (10)';

describe('pipeline', () => {
  it('Encoding device: auto encodes on the chosen GPU (decode too), or on the CPU when set so', async () => {
    const twoGpus: Capabilities = {
      ...caps,
      encoders: [...(caps.available ? caps.encoders : []), 'h264_nvenc'],
      hwaccels: ['cuda'],
      gpus: [
        { id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'RTX 3060' },
        { id: 'nvidia:1', vendor: 'nvidia', index: 1, name: 'RTX 3060' },
      ],
    };
    await setup({ capabilities: twoGpus });
    const autoH264 = () =>
      node('ev', 'core:encode-video', { codec: 'h264', encoder: 'auto', skipIf: 'never' });
    const wf = workflow(
      line(node('in', 'core:input-manual'), autoH264(), node('ro', 'core:replace-original')),
    );
    await t.deps.engine.start();
    const commandFor = async (device: string) => {
      setSetting(t.db, 'engine.encodeDevice', device, t.clock.now());
      const id = await queue(file(), wf, { dryRun: true, force: true });
      expect((await settled(id)).state).toBe('dry_run');
      return findJobResult(t.db, id)?.command ?? '';
    };
    const gpu1 = await commandFor('nvidia:1');
    expect(gpu1).toContain('-hwaccel cuda -hwaccel_device 1 -i');
    expect(gpu1).toMatch(/-c:0 h264_nvenc .*-gpu:0 1/);
    const cpu = await commandFor('cpu');
    expect(cpu).toContain('-c:0 libx264');
    expect(cpu).not.toContain('-hwaccel');
    // Auto, as before this setting: NVENC on ffmpeg's default GPU, no index.
    const auto = await commandFor('auto');
    expect(auto).toContain('-hwaccel cuda -i');
    expect(auto).not.toMatch(/ -gpu[: ]/);

    // CPU only and a node that names an NVENC encoder: an error, never a quiet GPU encode.
    setSetting(t.db, 'engine.encodeDevice', 'cpu', t.clock.now());
    const pinned = workflow(
      line(
        node('in', 'core:input-manual'),
        node('ev', 'core:encode-video', { codec: 'h264', encoder: 'h264_nvenc', skipIf: 'never' }),
        node('ro', 'core:replace-original'),
      ),
      false,
    );
    expect(t.deps.workflows.activate(pinned, 2, 'u').kind).toBe('invalid');
    setSetting(t.db, 'engine.encodeDevice', 'auto', t.clock.now());
    expect(t.deps.workflows.activate(pinned, 2, 'u').kind).toBe('ok');
  });

  it('two GPUs on auto: a job encodes on the GPU of the slot it got, and its command says so', async () => {
    const twoGpus: Capabilities = {
      ...caps,
      encoders: [...(caps.available ? caps.encoders : []), 'h264_nvenc'],
      hwaccels: ['cuda'],
      gpus: [
        { id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'RTX 3060' },
        { id: 'nvidia:1', vendor: 'nvidia', index: 1, name: 'RTX 3060' },
      ],
    };
    await setup({ capabilities: twoGpus });
    const wf = workflow(
      line(
        node('in', 'core:input-manual'),
        node('ev', 'core:encode-video', { codec: 'h264', encoder: 'auto', skipIf: 'never' }),
        node('ro', 'core:replace-original'),
      ),
    );
    const id = await queue(file(), wf);
    await t.deps.engine.start();
    await until('spawn', () => spawner.calls.length === 1);
    const args = spawner.calls[0]?.args.join(' ') ?? '';
    expect(args).toContain('-hwaccel cuda -hwaccel_device 0 -i');
    expect(args).toMatch(/-c:0 h264_nvenc .*-gpu:0 0/);
    expect(t.deps.engine.scheduler.status().encodeSlots).toEqual([
      { id: 'gpu:0', label: 'GPU 0 · RTX 3060', jobId: id },
      { id: 'gpu:1', label: 'GPU 1 · RTX 3060', jobId: null },
    ]);
    await spawner.complete({ bytes: 600 });
    expect((await settled(id)).state).toBe('done');
    expect(findJobResult(t.db, id)?.command).toContain('-gpu:0 0');
  });

  describe('an NVIDIA and an Intel GPU on auto', () => {
    const mixed = (hwaccels: string[]): Capabilities => ({
      ...caps,
      encoders: [...(caps.available ? caps.encoders : []), 'hevc_nvenc', 'hevc_qsv', 'h264_qsv'],
      hwaccels,
      gpus: [
        { id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'RTX 3060' },
        {
          id: 'intel:0000:07:00.0',
          vendor: 'intel',
          index: 0,
          name: 'Intel Arc A310',
          renderNode: '/dev/dri/renderD128',
          pci: '0000:07:00.0',
        },
      ],
    });
    /** Encode video to `codec` with `encoder`; with `profile`, a later node sets it on the video. */
    const flow = (codec: 'hevc' | 'h264', encoder: string, profile?: [string, string]) =>
      workflow(
        line(
          node('in', 'core:input-manual'),
          node('ev', 'core:encode-video', { codec, encoder, skipIf: 'never' }),
          ...(profile
            ? [node('pf', 'test:set-profile', { profile: profile[0], pixelFormat: profile[1] })]
            : []),
          node('ro', 'core:replace-original'),
        ),
      );
    const hevc = (encoder: string) => flow('hevc', encoder);
    /** Runs one job of `wf` to done; its ffmpeg argv, the row's `encodedOn` and the job id. */
    const encode = async (wf: string, intelFirst: boolean, codec: 'hevc' | 'h264' = 'hevc') => {
      fake.outputProbe = probeOf(
        [
          { type: 'video', codec, default: true },
          { type: 'audio', codec: 'aac', language: 'eng', default: true },
        ],
        { sizeBytes: 600 },
      );
      if (intelFirst) {
        setSetting(t.db, 'engine.gpuOrder', ['intel:0000:07:00.0'], t.clock.now());
      }
      const id = await queue(file(), wf);
      await t.deps.engine.start();
      await until('spawn', () => spawner.calls.length === 1);
      const args = spawner.calls[0]?.args.join(' ') ?? '';
      await spawner.complete({ bytes: 600 });
      const job = await settled(id);
      expect(job.state).toBe('done');
      return { args, encodedOn: findJob(t.db, id)?.encodedOn, id };
    };
    const planNote = (id: string) => findJobResult(t.db, id)?.plan?.streams[0]?.note ?? '';

    it('an auto HEVC job on the Intel slot encodes with QSV on that GPU and records it', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const { args, encodedOn } = await encode(hevc('auto'), true);
      expect(args).toContain('-c:0 hevc_qsv');
      expect(args).toContain('child_device=/dev/dri/renderD128');
      expect(args).not.toContain('_nvenc');
      expect(args).not.toContain('-hwaccel cuda');
      expect(args).toContain('-hwaccel qsv -hwaccel_output_format qsv -i');
      expect(encodedOn).toBe('Intel Arc A310 · 07:00.0');
    });

    it('the persisted plan names the encoder the job ran with', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const { id } = await encode(hevc('auto'), true);
      expect(planNote(id)).toContain('hevc_qsv');
      expect(planNote(id)).not.toContain('nvenc');
    });

    it('a retargeted stream keeps its profile: main10 renders hevc_qsv -profile main10', async () => {
      await setup({ capabilities: mixed(['cuda']), nodes: [setProfile] });
      const { args } = await encode(flow('hevc', 'auto', ['main10', 'yuv420p10le']), true);
      expect(args).toMatch(/-c:0 hevc_qsv .*-profile:0 main10 -filter:0 vpp_qsv=format=p010/);
    });

    it('an auto job that cannot render for the Intel GPU prepares with fit nvidia and takes GPU 0, even with Intel first', async () => {
      await setup({ capabilities: mixed(['cuda']), nodes: [setProfile] });
      const prepare = vi.spyOn(t.deps.engine.pipeline, 'prepare');
      // h264_qsv has no constrained-baseline profile.
      const wf = flow('h264', 'auto', ['constrained-baseline', 'yuv420p']);
      const { args, encodedOn } = await encode(wf, true, 'h264');
      await expect(prepare.mock.results[0]?.value).resolves.toEqual({
        lane: 'encode',
        fit: 'nvidia',
      });
      expect(args).toMatch(/-c:0 h264_nvenc .*-gpu:0 0/);
      expect(args).not.toContain('h264_qsv');
      expect(serverLog.warn).not.toHaveBeenCalledWith(
        expect.objectContaining({ msg: expect.stringContaining('encoding as built') }),
      );
      expect(encodedOn).toBe('GPU 0 · RTX 3060');
    });

    it('a software encode in a GPU slot records no GPU', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const { args, encodedOn } = await encode(hevc('libx265'), false);
      expect(args).toContain('-c:0 libx265');
      expect(encodedOn).toBeNull();
    });

    const NVENC_FAILED =
      '[hevc_nvenc @ 0x1] [error] OpenEncodeSessionEx failed: unsupported device (2)';
    const QSV_FAILED = '[hevc_qsv @ 0x55] [error] Error initializing an MFX session: -9.';
    /** Queues one job of `wf` and waits for its first ffmpeg; the job id. */
    const started = async (wf: string, intelFirst = false) => {
      fake.outputProbe = probeOf(
        [
          { type: 'video', codec: 'hevc', default: true },
          { type: 'audio', codec: 'aac', language: 'eng', default: true },
        ],
        { sizeBytes: 600 },
      );
      if (intelFirst) {
        setSetting(t.db, 'engine.gpuOrder', ['intel:0000:07:00.0'], t.clock.now());
      }
      const id = await queue(file(), wf);
      await t.deps.engine.start();
      await until('spawn', () => spawner.calls.length === 1);
      return id;
    };
    const fails = (line: string) => spawner.complete({ bytes: 0, code: 1, stderr: [line] });
    const warnings = (id: string) => findJobResult(t.db, id)?.warnings ?? [];

    it('an NVENC encode whose output stops growing is treated as a GPU failure: back to the queue for the Intel GPU', async () => {
      await setup({ capabilities: mixed(['cuda']), encodeStallMinutes: 0.001 });
      const id = await started(hevc('auto'));
      expect(spawner.calls[0]?.args).toContain('hevc_nvenc');
      spawner.emitProgress({ outTimeSeconds: 1, speed: 1, fps: 25, sizeBytes: 100 });
      t.clock.advance(70);
      await until('second spawn', () => spawner.calls.length === 2);
      expect(row(id)).toMatchObject({ attempt: 1, failedGpus: ['nvidia:0'] });
      expect(row(id).reason).toMatch(
        /^GPU 0 · RTX 3060 failed \(ffmpeg stopped writing output for 0\.001 minutes and was stopped.*\); trying another GPU$/,
      );
      expect(spawner.calls[1]?.args).toContain('hevc_qsv');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
    });

    it('an auto job whose NVENC encode fails on gpu:0 goes back to the queue and encodes on the Intel GPU, with a warning', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const id = await started(hevc('auto'));
      expect(spawner.calls[0]?.args).toContain('hevc_nvenc');
      await fails(NVENC_FAILED);
      await until('second spawn', () => spawner.calls.length === 2);
      expect(row(id)).toMatchObject({
        attempt: 1,
        failedGpus: ['nvidia:0'],
        reason:
          'GPU 0 · RTX 3060 failed (hevc_nvenc: OpenEncodeSessionEx failed: unsupported device (2)); trying another GPU',
      });
      const args = spawner.calls[1]?.args.join(' ') ?? '';
      expect(args).toContain('-c:0 hevc_qsv');
      expect(args).not.toContain('libx265');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
      expect(row(id).encodedOn).toBe('Intel Arc A310 · 07:00.0');
      expect(warnings(id)).toEqual([
        'GPU 0 · RTX 3060 failed (hevc_nvenc: OpenEncodeSessionEx failed: unsupported device (2)); trying another GPU',
      ]);
    });

    it('an auto job whose QSV encode fails on the Intel slot goes back to the queue for GPU 0, no software retry', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const id = await started(hevc('auto'), true);
      expect(spawner.calls[0]?.args).toContain('hevc_qsv');
      await fails(QSV_FAILED);
      await until('second spawn', () => spawner.calls.length === 2);
      expect(row(id)).toMatchObject({ attempt: 1, failedGpus: ['intel:0000:07:00.0'] });
      const args = spawner.calls[1]?.args.join(' ') ?? '';
      expect(args).toMatch(/-c:0 hevc_nvenc .*-gpu:0 0/);
      expect(args).not.toContain('libx265');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
    });

    it('a job that failed on GPU 0 and then on the Intel slot (CPU decoding too) has no GPU left: software, and records no GPU', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const id = await started(hevc('auto'));
      await fails(NVENC_FAILED);
      await until('Intel spawn', () => spawner.calls.length === 2);
      await until('encodedOn', () => row(id).encodedOn === 'Intel Arc A310 · 07:00.0');
      await fails(QSV_FAILED);
      await until('CPU-decode spawn', () => spawner.calls.length === 3);
      expect(spawner.calls[2]?.args).toContain('hevc_qsv');
      await fails(QSV_FAILED);
      await until('software spawn', () => spawner.calls.length === 4);
      expect(spawner.calls[3]?.args).toContain('libx265');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
      expect(row(id)).toMatchObject({
        attempt: 1,
        encodedOn: null,
        failedGpus: ['nvidia:0'],
      });
      expect(planNote(id)).toContain('libx265');
      expect(warnings(id)).toEqual([
        'GPU 0 · RTX 3060 failed (hevc_nvenc: OpenEncodeSessionEx failed: unsupported device (2)); trying another GPU',
        'the Intel GPU encode failed (hevc_qsv: Error initializing an MFX session: -9.); retried with the source decoded on the CPU',
        'the GPU encode failed (hevc_qsv: Error initializing an MFX session: -9.); encoded in software instead',
      ]);
    });

    const intelOnly = (): Capabilities => {
      const both = mixed([]);
      if (!both.available) throw new Error('the test capabilities have ffmpeg');
      return {
        ...both,
        encoders: both.encoders.filter((e) => !e.endsWith('_nvenc')),
        gpus: (both.gpus ?? []).filter((g) => g.vendor === 'intel'),
      };
    };
    const QSV_DECODE_FAILED = '[h264_qsv @ 0x5a] [error] Error querying IO surface';

    it('an Intel-only job whose GPU decode fails retries on the same GPU decoding on the CPU, not in software', async () => {
      await setup({ capabilities: intelOnly() });
      const id = await started(hevc('auto'));
      expect(spawner.calls[0]?.args.join(' ')).toContain('-hwaccel qsv -hwaccel_output_format qsv');
      await fails(QSV_DECODE_FAILED);
      await until('second spawn', () => spawner.calls.length === 2);
      const args = spawner.calls[1]?.args.join(' ') ?? '';
      expect(args).toContain('-c:0 hevc_qsv');
      expect(args).toContain('child_device=/dev/dri/renderD128');
      expect(args).not.toContain('-hwaccel');
      expect(args).not.toContain('libx265');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
      expect(row(id)).toMatchObject({
        attempt: 1,
        failedGpus: [],
        encodedOn: 'Intel Arc A310 · 07:00.0',
      });
      expect(planNote(id)).toContain('hevc_qsv');
      expect(warnings(id)).toEqual([
        'the Intel GPU encode failed (h264_qsv: Error querying IO surface); retried with the source decoded on the CPU',
      ]);
    });

    it('an Intel-only job that fails again with CPU decoding goes to software', async () => {
      await setup({ capabilities: intelOnly() });
      const id = await started(hevc('auto'));
      await fails(QSV_DECODE_FAILED);
      await until('CPU-decode spawn', () => spawner.calls.length === 2);
      await fails(QSV_FAILED);
      await until('software spawn', () => spawner.calls.length === 3);
      expect(spawner.calls[2]?.args).toContain('libx265');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
      expect(row(id).encodedOn).toBeNull();
      expect(warnings(id)).toHaveLength(2);
      expect(warnings(id)[1]).toMatch(/encoded in software instead$/);
    });

    it('after a restart, a job requeued from a failed GPU still carries its warning (from the row reason)', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      fake.outputProbe = probeOf(
        [
          { type: 'video', codec: 'hevc', default: true },
          { type: 'audio', codec: 'aac', language: 'eng', default: true },
        ],
        { sizeBytes: 600 },
      );
      const id = await queue(file(), hevc('auto'));
      // As the requeue left it before the restart: the warnings map of the old process is gone.
      const reason = 'GPU 0 · RTX 3060 failed (hevc_nvenc: x); trying another GPU';
      updateJob(t.db, id, { failedGpus: ['nvidia:0'], reason }, t.clock.now());
      await t.deps.engine.start();
      await until('spawn', () => spawner.calls.length === 1);
      expect(spawner.calls[0]?.args).toContain('hevc_qsv');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
      expect(warnings(id)).toEqual([reason]);
    });

    it('a workflow that names hevc_nvenc and fails on the only NVIDIA GPU goes to software in place, never to the Intel slot', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const id = await started(hevc('hevc_nvenc'));
      await fails(NVENC_FAILED);
      await until('software spawn', () => spawner.calls.length === 2);
      expect(spawner.calls[1]?.args).toContain('libx265');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
      expect(row(id).failedGpus).toEqual([]);
      expect(warnings(id)).toEqual([
        'the GPU encode failed (hevc_nvenc: OpenEncodeSessionEx failed: unsupported device (2)); encoded in software instead',
      ]);
      // The Render's work fell back: the warning is told on the Render's node too.
      expect(findJobResult(t.db, id)?.nodeProblems).toEqual([
        {
          workflowPath: [],
          nodeId: 'render-1',
          severity: 'warning',
          message:
            'the GPU encode failed (hevc_nvenc: OpenEncodeSessionEx failed: unsupported device (2)); encoded in software instead',
        },
      ]);
    });

    it('the same job on gpu:0 encodes with NVENC on GPU 0', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const { args, encodedOn } = await encode(hevc('auto'), false);
      expect(args).toMatch(/-c:0 hevc_nvenc .*-gpu:0 0/);
      expect(args).not.toContain('-init_hw_device');
      expect(encodedOn).toBe('GPU 0 · RTX 3060');
    });

    it('the plain Encode slot (no device) records no GPU', async () => {
      await setup({ capabilities: { ...caps, hwaccels: ['cuda'] } });
      const { args, encodedOn } = await encode(flow('h264', 'auto'), false, 'h264');
      expect(args).toContain('-c:0 h264_nvenc');
      expect(t.deps.engine.scheduler.status().encodeSlots.map((s) => s.id)).toEqual(['encode']);
      expect(encodedOn).toBeNull();
    });

    it.each([
      ['intel:0000:07:00.0', '-c:0 hevc_qsv', 'Intel Arc A310 · 07:00.0'],
      ['nvidia:0', '-c:0 hevc_nvenc', 'GPU 0 · RTX 3060'],
    ])('pinned to %s, the one Encode slot records the GPU by name', async (device, codec, name) => {
      await setup({ capabilities: mixed(['cuda']) });
      setSetting(t.db, 'engine.encodeDevice', device, t.clock.now());
      const { args, encodedOn } = await encode(hevc('auto'), false);
      expect(args).toContain(codec);
      expect(t.deps.engine.scheduler.status().encodeSlots).toEqual([
        { id: 'encode', label: 'Encode', jobId: null },
      ]);
      expect(encodedOn).toBe(name);
    });

    it('a workflow that names hevc_nvenc is not retargeted to Quick Sync, even with Intel first', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const { args } = await encode(hevc('hevc_nvenc'), true);
      expect(args).toContain('-c:0 hevc_nvenc');
      expect(args).not.toContain('hevc_qsv');
    });

    it('a workflow that names hevc_nvenc prepares with fit nvidia and takes the NVIDIA slot, even with Intel first', async () => {
      await setup({ capabilities: mixed(['cuda']) });
      const prepare = vi.spyOn(t.deps.engine.pipeline, 'prepare');
      const { args, encodedOn } = await encode(hevc('hevc_nvenc'), true);
      await expect(prepare.mock.results[0]?.value).resolves.toEqual({
        lane: 'encode',
        fit: 'nvidia',
      });
      expect(args).toMatch(/-c:0 hevc_nvenc .*-gpu:0 0/);
      expect(encodedOn).toBe('GPU 0 · RTX 3060');
    });

    it.each([
      ['auto', 'gpu'],
      ['libx265', 'software'],
    ])('a %s job prepares with fit %s', async (encoder, fit) => {
      await setup({ capabilities: mixed(['cuda']) });
      const prepare = vi.spyOn(t.deps.engine.pipeline, 'prepare');
      await encode(hevc(encoder), false);
      await expect(prepare.mock.results[0]?.value).resolves.toEqual({ lane: 'encode', fit });
    });

    it('without the CUDA hwaccel an auto QSV job prepares with fit intel and takes the Intel slot, even with GPU 0 first', async () => {
      await setup({ capabilities: mixed([]) });
      const prepare = vi.spyOn(t.deps.engine.pipeline, 'prepare');
      const { args, encodedOn } = await encode(hevc('auto'), false);
      await expect(prepare.mock.results[0]?.value).resolves.toEqual({
        lane: 'encode',
        fit: 'intel',
      });
      expect(args).toContain('-c:0 hevc_qsv');
      expect(args).toContain('child_device=/dev/dri/renderD128');
      expect(args).not.toContain('_nvenc');
      expect(encodedOn).toBe('Intel Arc A310 · 07:00.0');
    });
  });

  describe('NVENC with a picture change', () => {
    const nvidia = (filters: string[]): Capabilities => ({
      ...caps,
      encoders: [...(caps.available ? caps.encoders : []), 'hevc_nvenc'],
      filters: ['scale', 'bwdif', 'crop', 'cropdetect', ...filters],
      hwaccels: ['cuda'],
      gpus: [{ id: 'nvidia:0', vendor: 'nvidia', index: 0, name: 'RTX 3060' }],
    });
    const CUDA = ['hwupload', 'scale_cuda', 'bwdif_cuda', 'setsar'];
    /** Queues a 1920x1080 source through Encode video at 720p and waits for its first ffmpeg. */
    const started = async () => {
      fake.sourceProbe = probeOf(
        [
          { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
          { type: 'audio', codec: 'aac', language: 'eng', default: true },
        ],
        { sizeBytes: 1000 },
      );
      fake.outputProbe = probeOf(
        [
          { type: 'video', codec: 'hevc', default: true, width: 1280, height: 720 },
          { type: 'audio', codec: 'aac', language: 'eng', default: true },
        ],
        { sizeBytes: 600 },
      );
      const wf = workflow(
        line(
          node('in', 'core:input-manual'),
          node('ev', 'core:encode-video', {
            codec: 'hevc',
            encoder: 'auto',
            skipIf: 'never',
            maxResolution: '720p',
          }),
          node('ro', 'core:replace-original'),
        ),
      );
      // Pinned: the one Encode slot names GPU 0, so a failure can retry on it.
      setSetting(t.db, 'engine.encodeDevice', 'nvidia:0', t.clock.now());
      const id = await queue(file(), wf);
      await t.deps.engine.start();
      await until('spawn', () => spawner.calls.length === 1);
      return id;
    };

    it('keeps the frames on the GPU when ffmpeg has the CUDA filters', async () => {
      await setup({ capabilities: nvidia(CUDA) });
      const id = await started();
      const args = spawner.calls[0]?.args.join(' ') ?? '';
      expect(args).toContain(
        '-init_hw_device cuda=cuda:0 -filter_hw_device cuda -hwaccel cuda -hwaccel_output_format cuda -hwaccel_device cuda -i',
      );
      expect(args).toMatch(/-c:0 hevc_nvenc .* -filter:0 hwupload,scale_cuda=w=1280:h=720:format=/);
      expect(args).not.toContain('-pix_fmt:0');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
    });

    it('without scale_cuda in this ffmpeg: the CPU filters, as before', async () => {
      await setup({ capabilities: nvidia(['hwupload', 'bwdif_cuda']) });
      await started();
      const args = spawner.calls[0]?.args.join(' ') ?? '';
      expect(args).toContain('-hwaccel cuda -hwaccel_device 0 -i');
      expect(args).not.toContain('-hwaccel_output_format');
      expect(args).toContain('-filter:0 scale=w=1280:h=720');
    });

    it('a failed encode with GPU frames retries on the same GPU with the CPU filters, then software', async () => {
      await setup({ capabilities: nvidia(CUDA) });
      const id = await started();
      await spawner.complete({
        bytes: 0,
        code: 1,
        stderr: ['[Parsed_scale_cuda_1 @ 0x5a] [error] Unsupported input format: nv16'],
      });
      await until('second spawn', () => spawner.calls.length === 2);
      const args = spawner.calls[1]?.args.join(' ') ?? '';
      expect(args).toContain('-c:0 hevc_nvenc');
      expect(args).toContain('-hwaccel cuda -hwaccel_device 0 -i');
      expect(args).not.toContain('-hwaccel_output_format');
      expect(args).toContain('-filter:0 scale=w=1280:h=720');
      await spawner.complete({ bytes: 0, code: 1, stderr: [NVENC_DOWN] });
      await until('software spawn', () => spawner.calls.length === 3);
      expect(spawner.calls[2]?.args).toContain('libx265');
      await spawner.complete({ bytes: 600 });
      expect((await settled(id)).state).toBe('done');
      const warnings = findJobResult(t.db, id)?.warnings ?? [];
      expect(warnings[0]).toBe(
        'the NVIDIA GPU encode failed (Parsed_scale_cuda_1: Unsupported input format: nv16); retried with the picture changes on the CPU',
      );
      expect(warnings[1]).toMatch(/encoded in software instead$/);
    });
  });

  describe("a remote worker's slot", () => {
    const RTX = { id: 'nvidia:0', vendor: 'nvidia' as const, index: 0, name: 'RTX 3060' };
    const ARC = {
      id: 'intel:0000:07:00.0',
      vendor: 'intel' as const,
      index: 0,
      name: 'Intel Arc A310',
      renderNode: '/dev/dri/renderD128',
      pci: '0000:07:00.0',
    };
    /** This server: an NVIDIA and an Intel GPU, so an auto HEVC job fits either vendor. */
    const HERE: Capabilities = {
      ...caps,
      encoders: [...caps.encoders, 'hevc_nvenc', 'hevc_qsv', 'h264_qsv'],
      hwaccels: ['cuda', 'qsv'],
      gpus: [RTX, ARC],
    };
    /** A worker with one Intel GPU (and no NVENC). */
    const INTEL_THERE: Capabilities = {
      ...caps,
      encoders: [...caps.encoders.filter((e) => !e.endsWith('_nvenc')), 'hevc_qsv', 'h264_qsv'],
      hwaccels: ['qsv'],
      gpus: [ARC],
    };
    const ARC_THERE = 'Attic · Intel Arc A310 · 07:00.0';
    const hevcAuto = () =>
      workflow(
        line(
          node('in', 'core:input-manual'),
          node('ev', 'core:encode-video', { codec: 'hevc', encoder: 'auto', skipIf: 'never' }),
          node('ro', 'core:replace-original'),
        ),
      );
    /** The worker `Attic`, online on this server's version with `c` as its probe. */
    const worker = (c: Capabilities, cpuEncodes = true): WorkerRow => {
      t.db
        .prepare(
          `INSERT INTO workers (id, name, cpu_encodes, created_at) VALUES ('k1', 'Attic', ?, ?)`,
        )
        .run(cpuEncodes ? 1 : 0, t.clock.now().toISOString());
      recordWorkerHello(t.db, 'k1', {
        appVersion: t.deps.version,
        ffmpegVersion: '9.0.2',
        capabilities: c,
        encodeSlots: 1,
        at: t.clock.now().toISOString(),
      });
      return findWorker(t.db, 'k1') as WorkerRow;
    };
    /** Jobs for `names` that keep this server's encode slots busy (their ffmpeg never ends). */
    const busyHere = async (wf: string, names: string[]) => {
      for (const [i, name] of names.entries()) {
        const path = join(root, 'Show', name);
        await writeFile(path, Buffer.alloc(1000, 7));
        await queue(path, wf);
        if (i === 0) await t.deps.engine.start();
        await until(`${name} encoding here`, () => spawner.calls.length === i + 1);
      }
    };
    /** The lease the worker takes once the hub offers one. */
    const leaseFor = async (w: WorkerRow): Promise<Lease> => {
      await until('a lease', () => t.deps.workers.liveLeases().length === 1);
      const lease = await t.deps.workers.poll(w, 1, new AbortController().signal);
      if (lease === null || lease === 'hello') throw new Error('no lease');
      return lease;
    };
    const beat = (w: WorkerRow, lease: Lease, extra: Partial<HeartbeatBody> = {}) =>
      t.deps.workers.heartbeat(w, lease.leaseId, {
        phase: 'encode',
        paused: false,
        events: [],
        outputBytes: null,
        ...extra,
      });

    beforeEach(() => {
      fake.outputProbe = probeOf(
        [
          { type: 'video', codec: 'hevc', default: true },
          { type: 'audio', codec: 'aac', language: 'eng', default: true },
        ],
        { sizeBytes: 600 },
      );
    });

    it("waits for a busy server, then encodes on the worker's GPU with the argv rendered for it", async () => {
      await setup({ capabilities: HERE });
      const w = worker(INTEL_THERE);
      const wf = hevcAuto();
      await busyHere(wf, ['b.mkv', 'c.mkv']);
      // Both GPUs here run NVENC and QSV; the worker's only GPU is Intel.
      expect(spawner.calls[0]?.args).toContain('hevc_nvenc');
      const id = await queue(file(), wf);
      const lease = await leaseFor(w);
      expect(lease.jobId).toBe(id);
      const args = lease.args.join(' ');
      expect(args).toContain('-c:0 hevc_qsv');
      expect(args).toContain('child_device=/dev/dri/renderD128');
      expect(args).not.toContain('_nvenc');
      expect(args).not.toContain(root);
      expect(lease.args.at(-1)).toBe('{output}');
      await until('encoding there', () => row(id).encodedOn === ARC_THERE);
      expect(t.deps.engine.scheduler.status().encodeSlots.map((x) => [x.label, x.jobId])).toEqual([
        ['GPU 0 · RTX 3060', expect.any(String)],
        ['Intel Arc A310 · 07:00.0', expect.any(String)],
        [ARC_THERE, id],
      ]);
      beat(w, lease, { exit: { code: 0, signal: null } });
      const out = Buffer.alloc(600, 1);
      const sent = await t.deps.workers.upload(w, lease.leaseId, {
        length: out.length,
        sha256: createHash('sha256').update(out).digest('hex'),
        body: new Blob([out]).stream(),
      });
      expect(sent.status).toBe(200);
      const job = await settled(id);
      expect(job).toMatchObject({ state: 'done', encodedOn: ARC_THERE });
      expect(findJobResult(t.db, id)?.command).toContain('hevc_qsv');
      expect(await readFile(file())).toEqual(out);
      expect(spawner.calls).toHaveLength(2);
    });

    it("a GPU failure on the worker skips the worker's GPU, not this server's GPU of the same id", async () => {
      await setup({ capabilities: HERE });
      const w = worker(INTEL_THERE);
      const wf = hevcAuto();
      await busyHere(wf, ['b.mkv', 'c.mkv']);
      const id = await queue(file(), wf);
      const lease = await leaseFor(w);
      beat(w, lease, {
        events: [{ line: '[hevc_qsv @ 0x55] [error] Error initializing an MFX session: -9.' }],
        exit: { code: 1, signal: null },
      });
      await until('queued again', () => row(id).failedGpus.length === 1);
      expect(row(id)).toMatchObject({ attempt: 1, failedGpus: ['k1/intel:0000:07:00.0'] });
      expect(row(id).reason).toMatch(
        /^Attic · Intel Arc A310 · 07:00.0 failed .*; trying another GPU$/,
      );
      // The worker gets it no more; the Intel GPU here, once free, takes it.
      await until('ready again', () => row(id).lane === 'encode');
      expect(t.deps.workers.liveLeases()).toEqual([]);
      await spawner.complete({ bytes: 600 });
      await until('encoding here', () => spawner.calls.length === 3);
      expect(spawner.calls[2]?.args).toContain('hevc_qsv');
      await spawner.complete({ bytes: 600 });
      expect(await settled(id)).toMatchObject({
        state: 'done',
        encodedOn: 'Intel Arc A310 · 07:00.0',
      });
    });

    it('with every GPU failed, the worker encodes in software and "Encoded on" still names it', async () => {
      const nvidia = (gpus: (typeof RTX)[]): Capabilities => ({
        ...caps,
        encoders: [...caps.encoders, 'hevc_nvenc', 'h264_nvenc'],
        hwaccels: ['cuda'],
        gpus,
      });
      const RTX1 = { ...RTX, id: 'nvidia:1', index: 1 };
      await setup({ capabilities: nvidia([RTX, RTX1]) });
      const w = worker(nvidia([RTX]));
      const id = await queue(file(), hevcAuto());
      // Both GPUs here have failed this job already: only the worker's GPU is left.
      t.db
        .prepare('UPDATE jobs SET failed_gpus = ? WHERE id = ?')
        .run(JSON.stringify(['nvidia:0', 'nvidia:1']), id);
      await t.deps.engine.start();
      const first = await leaseFor(w);
      expect(first.args).toContain('hevc_nvenc');
      beat(w, first, { events: [{ line: NVENC_DOWN }], exit: { code: 1, signal: null } });
      await until('a software lease', () =>
        t.deps.workers.liveLeases().some((l) => l !== first.leaseId),
      );
      const soft = await t.deps.workers.poll(w, 1, new AbortController().signal);
      if (soft === null || soft === 'hello') throw new Error('no lease');
      expect(soft.args).toContain('libx265');
      expect(row(id).encodedOn).toBe('Attic');
      expect(spawner.calls).toEqual([]);
    });

    it('a shader upscale goes only to a worker where libplacebo runs on that GPU', async () => {
      const vulkan = (available: boolean) =>
        available
          ? [{ gpuId: 'nvidia:0', available: true as const, device: 'RTX 3060' }]
          : [{ gpuId: 'nvidia:0', available: false as const, error: 'no Vulkan driver' }];
      const nvidia = (v: boolean): Capabilities => ({
        ...caps,
        encoders: [...caps.encoders, 'hevc_nvenc', 'h264_nvenc'],
        hwaccels: ['cuda'],
        filters: [...caps.filters, 'scale', 'setsar', 'hwupload', 'hwdownload', 'libplacebo'],
        gpus: [RTX],
        vulkan: vulkan(v),
      });
      await setup({ capabilities: nvidia(true) });
      const w = worker(nvidia(false));
      fake.sourceProbe = probeOf(
        [
          { type: 'video', codec: 'hevc', default: true, width: 640, height: 360 },
          { type: 'audio', codec: 'aac', language: 'eng', default: true },
        ],
        { sizeBytes: 1000 },
      );
      const wf = workflow(
        line(
          node('in', 'core:input-manual'),
          node('ev', 'core:encode-video', {
            codec: 'h264',
            encoder: 'libx264',
            skipIf: 'never',
            upscaleTo: '720p',
            upscaleMethod: 'fsrcnnx',
          }),
          node('ro', 'core:replace-original'),
        ),
      );
      await busyHere(wf, ['b.mkv']);
      const id = await queue(file(), wf);
      await until('ready for a slot', () => row(id).lane === 'encode');
      t.deps.engine.scheduler.tick();
      await new Promise((r) => setTimeout(r, 50));
      // No Vulkan there: it waits for this server.
      expect(t.deps.workers.liveLeases()).toEqual([]);
      recordWorkerHello(t.db, w.id, {
        appVersion: t.deps.version,
        ffmpegVersion: '9.0.2',
        capabilities: nvidia(true),
        encodeSlots: 1,
        at: t.clock.now().toISOString(),
      });
      t.deps.engine.scheduler.tick();
      const lease = await leaseFor(w);
      expect(lease.jobId).toBe(id);
      // The worker's own shaders folder, on its GPU's Vulkan device.
      expect(lease.args.join(' ')).toContain(
        'custom_shader_path=/usr/share/transcoda/shaders/FSRCNNX_x2_8-0-4-1.glsl',
      );
      await until('encoding there', () => row(id).encodedOn === 'Attic');
    });

    it('a worker that takes no CPU encodes gets no software job; once it does, "Encoded on" names it', async () => {
      await setup();
      const w = worker(
        { ...caps, encoders: [...caps.encoders, 'hevc_nvenc'], hwaccels: ['cuda'], gpus: [RTX] },
        false,
      );
      const wf = workflow(
        line(
          node('in', 'core:input-manual'),
          node('ev', 'core:encode-video', { codec: 'hevc', encoder: 'libx265', skipIf: 'never' }),
          node('ro', 'core:replace-original'),
        ),
      );
      await busyHere(wf, ['b.mkv']);
      const id = await queue(file(), wf);
      await until('ready for a slot', () => row(id).lane === 'encode');
      t.deps.engine.scheduler.tick();
      await new Promise((r) => setTimeout(r, 50));
      expect(t.deps.workers.liveLeases()).toEqual([]);
      t.db.prepare('UPDATE workers SET cpu_encodes = 1').run();
      t.deps.engine.scheduler.tick();
      const lease = await leaseFor(w);
      expect(lease.args).toContain('libx265');
      await until('encoding there', () => row(id).encodedOn === 'Attic');
    });
  });
});
