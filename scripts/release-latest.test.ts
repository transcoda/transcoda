import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { command, highestRelease, isLatestRelease } from './release-latest.ts';

const script = join(import.meta.dirname, 'release-latest.ts');
const cli = (args: string[], stdin: string) =>
  spawnSync('node', [script, ...args], { encoding: 'utf8', input: stdin });

const TAGS = ['v0.1.0', 'v0.2.0', 'v0.2.1', 'v0.3.0', 'v0.10.0', 'v0.10.1'];

describe('highestRelease', () => {
  it('compares versions as numbers, not as text', () => {
    expect(highestRelease(['v0.9.0', 'v0.10.0', 'v0.2.0'])).toBe('v0.10.0');
    expect(highestRelease(['v1.0.0', 'v0.99.99'])).toBe('v1.0.0');
    expect(highestRelease(['v0.3.9', 'v0.3.10'])).toBe('v0.3.10');
  });

  it('ignores pre-releases, other tag families and malformed tags', () => {
    expect(
      highestRelease(['v0.3.0', 'v0.4.0-rc.1', 'sdk-v9.0.0', 'v0.5', 'v0.05.0', 'x', '']),
    ).toBe('v0.3.0');
  });

  it('trims surrounding whitespace, as from git or gh output', () => {
    expect(highestRelease(['  v0.2.0', 'v0.3.0\r'])).toBe('v0.3.0');
  });

  it('has none without a plain tag', () => {
    expect(highestRelease([])).toBeUndefined();
    expect(highestRelease(['v1.0.0-rc.1'])).toBeUndefined();
  });
});

describe('isLatestRelease', () => {
  it('is the highest release, whether or not the list names it yet', () => {
    expect(isLatestRelease('v0.10.1', TAGS)).toBe(true);
    expect(isLatestRelease('v0.10.2', TAGS)).toBe(true);
    expect(isLatestRelease('v0.11.0', TAGS)).toBe(true);
  });

  it('is never a patch cut from an older line', () => {
    expect(isLatestRelease('v0.2.2', TAGS)).toBe(false);
    expect(isLatestRelease('v0.3.1', TAGS)).toBe(false);
    // An older release re-run after a newer one exists.
    expect(isLatestRelease('v0.10.0', TAGS)).toBe(false);
  });

  it('is never a pre-release or a tag that is not a plain release', () => {
    expect(isLatestRelease('v0.11.0-rc.1', TAGS)).toBe(false);
    expect(isLatestRelease('sdk-v1.0.0', TAGS)).toBe(false);
    expect(isLatestRelease('v1.0', TAGS)).toBe(false);
  });

  it('is the first release', () => {
    expect(isLatestRelease('v0.1.0', [])).toBe(true);
    expect(isLatestRelease('v0.1.0', ['v0.1.0-rc.1', 'sdk-v1.0.0'])).toBe(true);
  });
});

describe('the command', () => {
  const stdin = `${TAGS.join('\n')}\nsdk-v1.2.0\nv0.11.0-rc.1\n`;

  it('prints whether the tag is the latest release', () => {
    expect(command(['v0.10.1'], stdin)).toBe('true');
    expect(command(['v0.2.2'], stdin)).toBe('false');
    expect(command(['v0.11.0-rc.1'], stdin)).toBe('false');
  });

  it('prints the highest plain release tag', () => {
    expect(command(['--highest'], stdin)).toBe('v0.10.1');
  });

  it('fails without a plain tag for --highest, and on bad arguments', () => {
    expect(() => command(['--highest'], 'v1.0.0-rc.1\n')).toThrow(/no plain/);
    expect(() => command([], stdin)).toThrow(/usage/);
    expect(() => command(['--latest'], stdin)).toThrow(/usage/);
    expect(() => command(['v0.1.0', 'v0.2.0'], stdin)).toThrow(/usage/);
  });

  // One node start per test: it takes seconds under emulation (pnpm test:docker on Apple silicon).
  it('runs as a script: reads stdin and prints the answer', () => {
    expect(cli(['v0.2.2'], stdin)).toMatchObject({ status: 0, stdout: 'false\n' });
  });

  it('exits 1 with the reason on bad input', () => {
    expect(cli(['--highest'], 'sdk-v1.0.0\n')).toMatchObject({ status: 1, stderr: /no plain/ });
  });
});
