import { describe, expect, it } from 'vitest';
import { ArgvRefused, workerArgv } from './argv.ts';

const IN = ['/s/in-0.mkv', '/s/in-1.png'];
const OUT = '/s/out.mkv';

describe('workerArgv', () => {
  it('swaps the placeholders for scratch files and allows only file input protocols', () => {
    expect(
      workerArgv(
        [
          '-hide_banner',
          '-i',
          '{input:0}',
          '-i',
          '{input:1}',
          '-map',
          '0:v',
          '-progress',
          'pipe:1',
          '{output}',
        ],
        IN,
        OUT,
      ),
    ).toEqual([
      '-hide_banner',
      '-protocol_whitelist',
      'file',
      '-i',
      '/s/in-0.mkv',
      '-protocol_whitelist',
      'file',
      '-i',
      '/s/in-1.png',
      '-map',
      '0:v',
      '-progress',
      'pipe:1',
      OUT,
    ]);
  });

  it.each([
    [['-i', '{input:0}', '-y', '/etc/passwd'], 'the output must be the last'],
    [['-i', '{input:0}', '{output}', '{output}'], 'the output must be the last'],
    [['-i', '/library/a.mkv', '{output}'], 'every -i must name'],
    [['-i', '{input:5}', '{output}'], 'every -i must name'],
    [['-i', 'http://x/a', '{output}'], 'every -i must name'],
    [['-i', '{input:0}', '-map', '{input:0}', '{output}'], 'a file placeholder may only'],
    [['-i', '{input:0}', '-vf', 'movie={input:1}', '{output}'], 'a file placeholder may only'],
    [['-i', '{input:0}', '-progress', '/tmp/p', '{output}'], '-progress must go'],
    [['-i', '{input:0}', '-attach', 'x', '{output}'], 'reads or writes a file'],
    [['-i', '{input:0}', '-filter_complex_script', 'x', '{output}'], 'reads or writes a file'],
    [['-i', '{input:0}', '-/filter_complex', 'x', '{output}'], 'reads a file'],
    [['-i', '{input:0}', '-passlogfile:v', 'x', '{output}'], 'reads or writes a file'],
  ])('refuses %j', (args, why) => {
    expect(() => workerArgv(args, IN, OUT)).toThrow(ArgvRefused);
    expect(() => workerArgv(args, IN, OUT)).toThrow(why);
  });
});
