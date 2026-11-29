import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { highestRelease, isLatestRelease } from './release-latest.ts';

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
    expect(cli(['v0.10.1'], stdin)).toMatchObject({ status: 0, stdout: 'true\n' });
    expect(cli(['v0.2.2'], stdin)).toMatchObject({ status: 0, stdout: 'false\n' });
    expect(cli(['v0.11.0-rc.1'], stdin)).toMatchObject({ status: 0, stdout: 'false\n' });
  });

  it('prints the highest plain release tag', () => {
    expect(cli(['--highest'], stdin)).toMatchObject({ status: 0, stdout: 'v0.10.1\n' });
  });

  it('fails without a plain tag for --highest, and on bad arguments', () => {
    expect(cli(['--highest'], 'v1.0.0-rc.1\n').status).toBe(1);
    expect(cli([], stdin).status).toBe(1);
    expect(cli(['--latest'], stdin).status).toBe(1);
    expect(cli(['v0.1.0', 'v0.2.0'], stdin).status).toBe(1);
  });
});
