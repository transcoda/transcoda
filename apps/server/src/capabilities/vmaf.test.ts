import { readFileSync } from 'node:fs';
import { VmafCapabilitySchema } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import type { Exec } from './ffmpeg.ts';
import { modelCheckArgs, probeVmaf, VMAF_MODELS } from './vmaf.ts';

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const VERSION = fixture('ffmpeg-version.txt');
const FILTERS = fixture('ffmpeg-filters.txt');

/** An exec that answers like an ffmpeg with libvmaf; `onModel` decides each model check. */
function fakeExec(
  opts: { filters?: string; onModel?: (args: string[]) => void } = {},
): Exec & { calls: string[][] } {
  const calls: string[][] = [];
  const exec = async (_file: string, args: string[]) => {
    calls.push(args);
    if (args.includes('-version')) return { stdout: VERSION, stderr: '' };
    if (args.includes('-filters')) return { stdout: opts.filters ?? FILTERS, stderr: '' };
    if (args.includes('-lavfi')) {
      opts.onModel?.(args);
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected args ${args.join(' ')}`);
  };
  return Object.assign(exec, { calls });
}

describe('probeVmaf', () => {
  it('is available with the version and the models that loaded', async () => {
    const exec = fakeExec();
    const caps = await probeVmaf('/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg', exec);
    expect(VmafCapabilitySchema.parse(caps)).toEqual({
      available: true,
      path: '/usr/lib/transcoda/ffmpeg-vmaf/ffmpeg',
      version: '9.0.2',
      models: ['vmaf_v0.6.1', 'vmaf_4k_v0.6.1', 'vmaf_v0.6.1neg'],
    });
    // One model check per model, each scoring with that model.
    const checks = exec.calls.filter((a) => a.includes('-lavfi'));
    expect(checks).toEqual(VMAF_MODELS.map((m) => modelCheckArgs(m)));
  });

  it('a missing binary is unavailable with the reason, never a throw', async () => {
    const failing: Exec = async () => {
      throw new Error('spawn /nope/ffmpeg ENOENT');
    };
    expect(await probeVmaf('/nope/ffmpeg', failing)).toEqual({
      available: false,
      path: '/nope/ffmpeg',
      error: 'spawn /nope/ffmpeg ENOENT',
    });
  });

  it('a binary the child wrapper cannot start gives its one line, not the whole command', async () => {
    const failing: Exec = async () => {
      throw Object.assign(new Error('Command failed: /usr/bin/setpriv ... /nope/ffmpeg -version'), {
        stderr: 'setpriv: failed to execute /nope/ffmpeg: No such file or directory\n',
      });
    };
    expect(await probeVmaf('/nope/ffmpeg', failing)).toMatchObject({
      available: false,
      error: 'setpriv: failed to execute /nope/ffmpeg: No such file or directory',
    });
  });

  it('an ffmpeg without libvmaf is unavailable (vmafmotion does not count)', async () => {
    const filters = FILTERS.split('\n')
      .filter((l) => !/\blibvmaf\b/.test(l))
      .join('\n');
    expect(filters).toContain('vmafmotion');
    expect(await probeVmaf('ffmpeg', fakeExec({ filters }))).toEqual({
      available: false,
      path: 'ffmpeg',
      error: 'this ffmpeg has no libvmaf filter',
    });
  });

  it('a model that does not load is unavailable, named, with the line that says why', async () => {
    const exec = fakeExec({
      onModel: (args) => {
        if (args.some((a) => a.includes('vmaf_4k_v0.6.1'))) {
          throw Object.assign(new Error('Command failed'), {
            stderr:
              '[Parsed_libvmaf_0 @ 0x1] could not load libvmaf model with version: vmaf_4k_v0.6.1\nError : Invalid argument\n',
          });
        }
      },
    });
    expect(await probeVmaf('ffmpeg', exec)).toEqual({
      available: false,
      path: 'ffmpeg',
      error: 'VMAF model vmaf_4k_v0.6.1: could not load libvmaf model with version: vmaf_4k_v0.6.1',
    });
  });
});
