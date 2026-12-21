import { describe, expect, it } from 'vitest';
import {
  inputPlaceholder,
  isPlaceholder,
  OUTPUT_PLACEHOLDER,
  resolveArgs,
} from './placeholders.ts';

describe('file placeholders', () => {
  const files = { inputs: ['/lib/a.mkv', '/tc/j1/sidecar-1.srt'], output: '/tc/j1/out.mkv' };

  it('resolves whole arguments only, and keeps every other argument as it is', () => {
    expect(
      resolveArgs(
        ['-i', '{input:0}', '-i', '{input:1}', '-metadata', 'title={output}', '{output}'],
        files,
      ),
    ).toEqual([
      '-i',
      '/lib/a.mkv',
      '-i',
      '/tc/j1/sidecar-1.srt',
      '-metadata',
      'title={output}',
      '/tc/j1/out.mkv',
    ]);
  });

  it('throws for a placeholder with no file', () => {
    expect(() => resolveArgs(['-i', '{input:2}'], files)).toThrow(
      'no file for the placeholder {input:2}',
    );
  });

  it('knows its own shapes and nothing near them', () => {
    expect(inputPlaceholder(3)).toBe('{input:3}');
    expect(isPlaceholder(OUTPUT_PLACEHOLDER)).toBe(true);
    expect(isPlaceholder('{input:0}')).toBe(true);
    expect(isPlaceholder('{input:12}')).toBe(true);
    for (const near of [
      '{input:01}',
      '{input:}',
      '{input:-1}',
      ' {output}',
      '{output} ',
      '{out}',
    ]) {
      expect(isPlaceholder(near)).toBe(false);
    }
  });
});
