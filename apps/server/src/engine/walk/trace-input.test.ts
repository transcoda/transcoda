import { MAX_TRACE_INPUT_TRACKS, TRACE_HIDDEN, TraceInputSchema } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { modelFromProbe } from '../model/model.ts';
import { probeOf } from '../testing/builders.ts';
import { clipRecord, traceInput, tracksOf } from './trace-input.ts';

describe('clipRecord', () => {
  it('hides values of keys that may hold a secret, keeps empty ones', () => {
    const { values } = clipRecord({
      password: 'hunter2',
      apiKey: 'abc',
      authToken: 'x',
      auth: 'y',
      headers: { 'X-Token': 'z' },
      token: '',
      author: 'Ada',
      mode: 'copy',
    });
    expect(values).toEqual({
      password: TRACE_HIDDEN,
      apiKey: TRACE_HIDDEN,
      authToken: TRACE_HIDDEN,
      auth: TRACE_HIDDEN,
      headers: TRACE_HIDDEN,
      token: '',
      author: 'Ada',
      mode: 'copy',
    });
  });

  it('keeps only the scheme and host of a URL, at any depth', () => {
    const { values } = clipRecord({
      url: 'https://example.com/hook/abc?token=1',
      servers: [{ base: 'http://media.example.com:8096/x' }],
      folder: '/media/movies',
    });
    expect(values).toEqual({
      url: 'https://example.com/…',
      servers: [{ base: 'http://media.example.com:8096/…' }],
      folder: '/media/movies',
    });
  });

  it('clips long strings, long lists and deep values', () => {
    const { values } = clipRecord({
      text: 'a'.repeat(250),
      list: Array.from({ length: 25 }, (_, i) => i),
      deep: { a: { b: { c: { d: { e: 1 } } } } },
    });
    expect(values.text).toBe(`${'a'.repeat(200)}…`);
    expect(values.list).toEqual([...Array.from({ length: 20 }, (_, i) => i), '… 5 more']);
    expect(values.deep).toEqual({ a: { b: { c: { d: '…' } } } });
  });

  it('leaves out the keys past 4 kB and counts them', () => {
    const record = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`k${i}`, 'x'.repeat(190)]),
    );
    const { values, cut } = clipRecord(record);
    expect(JSON.stringify(values).length).toBeLessThanOrEqual(4000);
    expect(Object.keys(values).length + cut).toBe(40);
    expect(cut).toBeGreaterThan(0);
  });
});

describe('tracksOf', () => {
  it(`lists at most ${MAX_TRACE_INPUT_TRACKS} tracks and counts the rest`, () => {
    const probe = probeOf(Array.from({ length: 40 }, () => ({ type: 'audio' as const })));
    const { tracks, tracksCut } = tracksOf(modelFromProbe(probe));
    expect(tracks).toHaveLength(MAX_TRACE_INPUT_TRACKS);
    expect(tracksCut).toBe(40 - MAX_TRACE_INPUT_TRACKS);
  });

  it('lists the kept tracks in output order', () => {
    const model = modelFromProbe(
      probeOf([{ type: 'video' }, { type: 'audio' }, { type: 'audio' }]),
    );
    const [, a1, a2] = model.streams;
    if (!a1 || !a2) throw new Error('no audio');
    a1.keep = false;
    a2.order = -1;
    expect(tracksOf(model).tracks?.map((t) => t.index)).toEqual([2, 0]);
  });
});

describe('traceInput', () => {
  it('leaves out what does not apply, and its result fits the trace schema', () => {
    expect(traceInput({ settings: null, data: {} })).toEqual({});
    const input = traceInput({
      model: modelFromProbe(probeOf([{ type: 'video' }])),
      settings: { mode: 'copy' },
      data: { language: 'unknown' },
    });
    expect(TraceInputSchema.parse(input)).toEqual(input);
  });
});
