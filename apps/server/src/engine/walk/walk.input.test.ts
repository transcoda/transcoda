import { describe, expect, it } from 'vitest';
import { edge, node } from '../../workflows/testing.ts';
import { fileOf, probeOf } from '../testing/builders.ts';
import { mainGraph, setup } from './testing.ts';
import { walk } from './walk.ts';

// What each trace entry records as the node's input (`TraceEntry.input`): the file's tracks as they
// reached it, its settings with defaults filled in, and its data inputs.

const PROBE = probeOf([
  { type: 'video' },
  { type: 'audio', language: 'eng', default: true },
  { type: 'audio', language: 'jpn' },
  { type: 'subtitle', language: 'jpn', forced: true },
]);

async function run() {
  const { deps, trace } = setup();
  const graph = mainGraph(
    [
      node('in', 'core:input-manual'),
      node('lang', 'test:data-language', { language: 'fra' }),
      node('c', 'test:cond', {}),
      node('keep', 'core:keep-languages', { languages: ['en'], keepOriginal: false }),
      node('a', 'test:act', { arg: 'x' }),
      node('hook', 'core:notify-webhook', {
        url: 'https://hooks.example.com/abc/s3cret?token=t0ken',
      }),
    ],
    [
      edge('in', 'c'),
      edge('lang', 'c', { from: 'language', to: 'language' }),
      edge('c', 'keep', { from: 'pass' }),
      edge('keep', 'a'),
      edge('a', 'hook'),
    ],
  );
  const result = await walk(deps, {
    graph,
    probe: PROBE,
    file: fileOf('/media/a.mkv', 1000),
    attempt: 1,
  });
  if (result.kind !== 'built') throw new Error(JSON.stringify(result));
  const entry = (id: string) => trace.find((e) => e.nodeId === id);
  return { trace, entry };
}

describe('walk: what each node got', () => {
  it('a condition sees the source tracks, its settings with defaults and its data inputs', async () => {
    const { entry } = await run();
    expect(entry('c')?.input).toEqual({
      tracks: [
        { index: 0, type: 'video', codec: 'hevc', language: null, default: false, forced: false },
        { index: 1, type: 'audio', codec: 'aac', language: 'eng', default: true, forced: false },
        { index: 2, type: 'audio', codec: 'aac', language: 'jpn', default: false, forced: false },
        {
          index: 3,
          type: 'subtitle',
          codec: 'subrip',
          language: 'jpn',
          default: false,
          forced: true,
        },
      ],
      settings: { port: 'pass' },
      data: { language: 'fra' },
    });
  });

  it('a data node records its settings with defaults filled in, and no tracks', async () => {
    const { entry } = await run();
    expect(entry('lang')?.input).toEqual({ settings: { language: 'fra', fail: false } });
  });

  it('an action sees the tracks the steps before it left', async () => {
    const { entry } = await run();
    expect(entry('keep')?.input?.tracks?.map((t) => t.index)).toEqual([0, 1, 2, 3]);
    expect(entry('keep')?.input?.settings).toEqual({
      languages: ['en'],
      keepOriginal: false,
      keepUntagged: true,
    });
    // Keep languages dropped the Japanese tracks before the next action ran.
    expect(entry('a')?.input?.tracks?.map((t) => t.index)).toEqual([0, 1]);
    expect(entry('a')?.input?.settings).toEqual({ arg: 'x', fail: false });
  });

  it('a webhook URL keeps only its scheme and host', async () => {
    const { entry, trace } = await run();
    expect(entry('hook')?.input?.settings).toEqual({
      url: 'https://hooks.example.com/…',
      method: 'POST',
    });
    expect(JSON.stringify(trace)).not.toMatch(/s3cret|t0ken/);
  });

  it('a node that runs no hook records no input', async () => {
    const { entry } = await run();
    expect(entry('in')?.input).toBeUndefined();
  });
});
