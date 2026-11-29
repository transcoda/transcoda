import {
  type AnyNodeDefinition,
  type BuildContext,
  type BuildModel,
  corePluginContext,
  type ProbeResult,
} from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { diffFromProbe, isIdentity, modelFromProbe } from '../../engine/model/model.ts';
import { capsOf, fileOf, probeOf } from '../../engine/testing/builders.ts';
import { keepLanguages } from './actions.ts';
import { createExtractSubtitles, extractSubtitles, sidecarFileName } from './extract-subtitles.ts';

const DIR = '/lib/Example Show';
const VIDEO = `${DIR}/Example Show S01E03.mkv`;

const probe = probeOf([
  { type: 'video', codec: 'h264', default: true },
  { type: 'audio', codec: 'aac', language: 'eng', default: true },
  { type: 'subtitle', codec: 'subrip', language: 'eng', default: true },
  { type: 'subtitle', codec: 'ass', language: 'deu', forced: true },
  { type: 'subtitle', codec: 'hdmv_pgs_subtitle', language: 'fra' },
  { type: 'subtitle', codec: 'dvd_subtitle', language: 'spa' },
  { type: 'subtitle', codec: 'subrip', language: 'eng', dispositions: ['hearing_impaired'] },
  { type: 'subtitle', codec: 'subrip', language: 'eng', title: 'Commentary' },
]);

function ctx(p: ProbeResult = probe, model: BuildModel = modelFromProbe(p)): BuildContext {
  return {
    probe: p,
    file: fileOf(VIDEO, p.sizeBytes),
    data: {},
    capabilities: capsOf(['libx264', 'aac']),
    log: () => {},
    plugin: corePluginContext(),
    model,
  };
}

function build(def: AnyNodeDefinition, c: BuildContext, raw: Record<string, unknown> = {}) {
  if (!def.build) throw new Error(`${def.type} has no build`);
  return def.build(c, def.settings.parse(raw));
}

/** The node over a folder that holds `there` (file names). */
const nodeWith = (...there: string[]) =>
  createExtractSubtitles(async (path) => there.map((f) => `${DIR}/${f}`).includes(path));

describe('core:extract-subtitles', () => {
  it('has the agreed settings defaults and metadata', () => {
    expect(extractSubtitles.settings.parse({})).toEqual({
      languages: [],
      tracks: 'all',
      imageSubtitles: false,
      removeFromFile: false,
      ifExists: 'keep',
    });
    expect(extractSubtitles).toMatchObject({
      type: 'core:extract-subtitles',
      version: 1,
      kind: 'action',
      icon: 'captions',
      title: 'Extract subtitles to files',
    });
  });

  it('names files the way Jellyfin and Plex read them', () => {
    const t = (language: string | null, forced = false, sdh = false) => ({ language, forced, sdh });
    expect(sidecarFileName(VIDEO, t('eng'), 'srt')).toBe('Example Show S01E03.en.srt');
    expect(sidecarFileName(VIDEO, t('ger', true), 'ass')).toBe('Example Show S01E03.de.forced.ass');
    expect(sidecarFileName(VIDEO, t('eng', false, true), 'srt')).toBe(
      'Example Show S01E03.en.sdh.srt',
    );
    // No two-letter code: three letters. No language: none in the name.
    expect(sidecarFileName(VIDEO, t('haw'), 'srt')).toBe('Example Show S01E03.haw.srt');
    expect(sidecarFileName(VIDEO, t(null, true), 'sup')).toBe('Example Show S01E03.forced.sup');
  });

  it('plans every text track as a file, the first of a name wins; image and VobSub skipped', async () => {
    const r = await build(nodeWith(), ctx());
    expect(r.model.sidecarOutputs).toEqual([
      {
        sourceIndex: 2,
        file: 'Example Show S01E03.en.srt',
        codec: 'copy',
        format: 'srt',
        ifExists: 'keep',
        label: { language: 'eng', forced: false, sdh: false, codec: 'subrip' },
      },
      {
        sourceIndex: 3,
        file: 'Example Show S01E03.de.forced.ass',
        codec: 'copy',
        format: 'ass',
        ifExists: 'keep',
        label: { language: 'deu', forced: true, sdh: false, codec: 'ass' },
      },
      {
        sourceIndex: 6,
        file: 'Example Show S01E03.en.sdh.srt',
        codec: 'copy',
        format: 'srt',
        ifExists: 'keep',
        label: { language: 'eng', forced: false, sdh: true, codec: 'subrip' },
      },
    ]);
    expect(r.findings).toEqual({
      written: [
        'Example Show S01E03.en.srt',
        'Example Show S01E03.de.forced.ass',
        'Example Show S01E03.en.sdh.srt',
      ],
      skipped: [
        { track: 'subtitle #4', reason: 'an image subtitle (PGS); image subtitles are off' },
        {
          track: 'subtitle #5',
          reason: 'VobSub (DVD) subtitles cannot be written to .idx/.sub',
        },
        {
          track: 'subtitle #7',
          reason: 'Example Show S01E03.en.srt is already written from subtitle #2',
        },
      ],
    });
    // Kept in the file: every track stays, and the files alone make it a change.
    expect(r.model.streams.every((s) => s.keep)).toBe(true);
    expect(isIdentity(r.model, probe)).toBe(false);
    expect(diffFromProbe(r.model, probe)).toEqual([
      'write subtitle #2 to Example Show S01E03.en.srt',
      'write subtitle #3 to Example Show S01E03.de.forced.ass',
      'write subtitle #6 to Example Show S01E03.en.sdh.srt',
    ]);
  });

  it('PGS as .sup with image subtitles on; mov_text converts to SubRip', async () => {
    const mp4 = probeOf(
      [
        { type: 'video', codec: 'h264', default: true },
        { type: 'subtitle', codec: 'mov_text', language: 'eng' },
      ],
      { container: 'mp4' },
    );
    const r = await build(nodeWith(), ctx(mp4), { imageSubtitles: true });
    expect(r.model.sidecarOutputs?.map((o) => [o.file, o.codec, o.format])).toEqual([
      ['Example Show S01E03.en.srt', 'srt', 'srt'],
    ]);
    expect(diffFromProbe(r.model, mp4)).toEqual([
      'write subtitle #1 to Example Show S01E03.en.srt (convert mov_text→srt)',
    ]);
    const pgs = await build(nodeWith(), ctx(), { imageSubtitles: true, languages: ['fr'] });
    expect(pgs.model.sidecarOutputs?.map((o) => [o.file, o.codec, o.format])).toEqual([
      ['Example Show S01E03.fr.sup', 'copy', 'sup'],
    ]);
  });

  it('picks tracks by language and by forced or default', async () => {
    const files = async (raw: Record<string, unknown>) =>
      ((await build(nodeWith(), ctx(), raw)).model.sidecarOutputs ?? []).map((o) => o.sourceIndex);
    expect(await files({ languages: ['de'] })).toEqual([3]);
    expect(await files({ tracks: 'forced' })).toEqual([3]);
    expect(await files({ tracks: 'not-forced' })).toEqual([2, 6]);
    expect(await files({ tracks: 'default' })).toEqual([2]);
  });

  it('removes the extracted tracks from the file when asked, saying where they went', async () => {
    const r = await build(nodeWith(), ctx(), { removeFromFile: true, languages: ['en'] });
    const dropped = r.model.streams.filter((s) => !s.keep);
    expect(dropped.map((s) => [s.sourceIndex, s.dropReason])).toEqual([
      [2, 'extracted to Example Show S01E03.en.srt'],
      [6, 'extracted to Example Show S01E03.en.sdh.srt'],
    ]);
    expect(diffFromProbe(r.model, probe)).toContain(
      'drop subtitle #2 (extracted to Example Show S01E03.en.srt)',
    );
    expect(r.reason).toContain('remove the tracks from the file');
  });

  it('a file already there is kept with its track, or replaced when asked', async () => {
    const there = nodeWith('Example Show S01E03.en.srt');
    const kept = await build(there, ctx(), { languages: ['en'], removeFromFile: true });
    expect(kept.model.sidecarOutputs?.map((o) => o.sourceIndex)).toEqual([6]);
    expect(kept.model.streams.find((s) => s.sourceIndex === 2)?.keep).toBe(true);
    expect(kept.reason).toContain(
      'skipped subtitle #2: Example Show S01E03.en.srt is already there',
    );
    const replaced = await build(there, ctx(), { languages: ['en'], ifExists: 'replace' });
    expect(replaced.model.sidecarOutputs?.map((o) => [o.sourceIndex, o.ifExists])).toEqual([
      [2, 'replace'],
      [6, 'replace'],
    ]);
    expect(replaced.reason).toContain('(subtitle #2, replacing the file there)');
  });

  it('nothing to write leaves the model as it was; a second node skips what the first wrote', async () => {
    const none = await build(nodeWith(), ctx(), { languages: ['ja'] });
    expect(none.model.sidecarOutputs).toBeUndefined();
    expect(none.reason).toMatch(/^no subtitle file to write; /);
    const first = await build(nodeWith(), ctx(), { languages: ['de'] });
    const second = await build(nodeWith(), ctx(probe, first.model), {});
    expect(second.model.sidecarOutputs?.map((o) => o.sourceIndex)).toEqual([3, 2, 6]);
    expect(second.findings).toMatchObject({
      written: ['Example Show S01E03.en.srt', 'Example Show S01E03.en.sdh.srt'],
    });
    expect(second.reason).toContain('skipped subtitle #3: already written by an earlier node');
  });

  it('a track an earlier node dropped is not extracted', async () => {
    const kept = await build(keepLanguages, ctx(), {
      languages: ['de'],
      keepUnknown: false,
    });
    const r = await build(nodeWith(), ctx(probe, kept.model), {});
    expect(r.model.sidecarOutputs?.map((o) => o.sourceIndex)).toEqual([3]);
  });
});
