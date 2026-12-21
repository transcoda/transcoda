import type { StreamPlan } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf, withSidecar } from '../testing/builders.ts';
import { modelFromProbe } from './model.ts';
import { isPlaceholder, resolveArgs } from './placeholders.ts';
import { RenderError, renderArgs, renderEncodeArgs } from './render.ts';

const probe = probeOf(
  [
    { type: 'video', codec: 'hevc', hdr: 'dolby-vision', frameRate: 24 },
    { type: 'video', codec: 'png', attachedPic: true },
    { type: 'audio', codec: 'aac', language: 'eng' },
  ],
  { container: 'mp4' },
);

/** Every kind of file the encode reads: the source, a sidecar copy, a Dolby Vision file, a cover. */
function everyFile() {
  const model = withSidecar(
    { ...modelFromProbe(probe), container: 'mkv' as const },
    1,
    'Show.de.srt',
  );
  Object.assign(model.streams[0] as StreamPlan, {
    dolbyVision: { from: 7, to: '8.1', enhancementLayer: 'mel' },
  });
  return {
    model,
    input: '/lib/Show.mp4',
    output: '/tc/j1/out.mkv',
    coverFiles: new Map([[1, '/tc/j1/cover-1.png']]),
    extraInputFiles: new Map([[1, '/tc/j1/sidecar-1.srt']]),
  };
}

describe('renderEncodeArgs', () => {
  it('names each file by placeholder, in argv order, and resolves to renderArgs exactly', () => {
    const r = everyFile();
    const { args, files } = renderEncodeArgs(r);
    expect(files).toEqual({
      inputs: [
        '/lib/Show.mp4',
        '/tc/j1/sidecar-1.srt',
        '/tc/j1/dolby-vision-0.mkv',
        '/tc/j1/cover-1.png',
      ],
      output: '/tc/j1/out.mkv',
    });
    // `{input:N}` is ffmpeg's input N for every `-i`; the covers come after them.
    const reads = args.flatMap((a, n) => (a === '-i' || a === '-attach' ? [args[n + 1]] : []));
    expect(reads).toEqual(['{input:0}', '{input:1}', '{input:2}', '{input:3}']);
    expect(args.at(-1)).toBe('{output}');
    // No path is left in the argv: a worker can be given it as it is.
    expect(args.filter((a) => a.startsWith('/'))).toEqual([]);
    expect(resolveArgs(args, files)).toEqual(renderArgs(r));
  });

  it('refuses a model argument that is itself a placeholder', () => {
    for (const arg of ['{output}', '{input:0}', '{input:9}']) {
      const r = everyFile();
      r.model.globalArgs = ['-metadata', arg];
      expect(() => renderEncodeArgs(r)).toThrow(
        new RenderError(`an argument is a file placeholder: ${JSON.stringify(arg)}`),
      );
    }
  });

  it('keeps refusing a NUL byte in a file path', () => {
    const r = { ...everyFile(), extraInputFiles: new Map([[1, '/tc/j1/side\0car.srt']]) };
    expect(() => renderEncodeArgs(r)).toThrow(/NUL byte/);
  });

  it('a model argument that only contains a placeholder is no placeholder', () => {
    const r = everyFile();
    r.model.globalArgs = ['-metadata', 'comment={output}'];
    const { args } = renderEncodeArgs(r);
    expect(args.filter(isPlaceholder)).toHaveLength(5);
    expect(renderArgs(r)).toContain('comment={output}');
  });
});
