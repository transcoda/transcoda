import { DolbyVisionCapabilitySchema } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import {
  parseDoviToolVersion,
  parseMkvmergeVersion,
  probeDolbyVisionTools,
} from './dolby-vision.ts';
import type { Exec } from './ffmpeg.ts';

const PATHS = { doviTool: '/usr/lib/transcoda/dovi_tool', mkvmerge: 'mkvmerge' };

/** An exec that answers like both tools, or fails for the one named. */
function fakeExec(failing?: string, err?: unknown): Exec {
  return async (file) => {
    if (file === failing) throw err;
    if (file === PATHS.doviTool) return { stdout: 'dovi_tool 2.3.4\n', stderr: '' };
    return { stdout: "mkvmerge v74.0.0 ('You Oughta Know') 64-bit\n", stderr: '' };
  };
}

describe('probeDolbyVisionTools', () => {
  it('is available with both versions', async () => {
    const caps = await probeDolbyVisionTools(PATHS, fakeExec());
    expect(DolbyVisionCapabilitySchema.parse(caps)).toEqual({
      available: true,
      doviTool: { path: PATHS.doviTool, version: '2.3.4' },
      mkvmerge: { path: 'mkvmerge', version: '74.0.0' },
    });
  });

  it('a missing dovi_tool is unavailable with the reason, never a throw', async () => {
    const missing = Object.assign(new Error('spawn dovi_tool ENOENT'), { code: 'ENOENT' });
    expect(await probeDolbyVisionTools(PATHS, fakeExec(PATHS.doviTool, missing))).toEqual({
      available: false,
      error: 'dovi_tool not found at /usr/lib/transcoda/dovi_tool',
    });
  });

  it('a missing mkvmerge behind the child wrapper is named too', async () => {
    const missing = Object.assign(new Error('Command failed: /usr/bin/setpriv … mkvmerge'), {
      stderr: 'setpriv: failed to execute mkvmerge: No such file or directory\n',
    });
    expect(await probeDolbyVisionTools(PATHS, fakeExec('mkvmerge', missing))).toEqual({
      available: false,
      error: 'mkvmerge not found at mkvmerge',
    });
  });

  it('another program at the path is unavailable', async () => {
    const exec: Exec = async () => ({ stdout: 'something else 1.0\n', stderr: '' });
    expect(await probeDolbyVisionTools(PATHS, exec)).toEqual({
      available: false,
      error: 'dovi_tool: unrecognized dovi_tool --version output',
    });
  });
});

describe('version parsing', () => {
  it("reads each tool's version line", () => {
    expect(parseDoviToolVersion('dovi_tool 2.3.4\n')).toBe('2.3.4');
    expect(parseMkvmergeVersion("mkvmerge v82.0 ('I'm The President') 64-bit\n")).toBe('82.0');
    expect(() => parseMkvmergeVersion('mkvinfo v74.0.0')).toThrow();
  });
});
