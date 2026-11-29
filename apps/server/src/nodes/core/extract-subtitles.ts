// Extract subtitles to files: plans subtitle tracks of the source as files next to the video
// (`BuildModel.sidecarOutputs`), named the way Jellyfin and Plex read them, and may take the
// tracks out of the file. The engine extracts them and the write step puts them in place
// (docs/dev/engine.md, "Subtitle files written next to the video").
import { basename, dirname, extname, join } from 'node:path';
import type { SidecarOutput } from '@transcoda/sdk';
import { defineNode } from '@transcoda/sdk';
import { z } from 'zod';
import { isExtraStream, isPlainFileName, sidecarFormatOf } from '../../engine/model/model.ts';
import { nodeFsOps } from '../../platform/fs-ops.ts';
import { filePort, LanguageCodeSchema } from './common.ts';
import { copyModel, matchesLanguage, reasonTag } from './stream-rules.ts';

/** Is there a file (or anything else) at this path? Never follows a symlink. */
type Exists = (path: string) => Promise<boolean>;

const IMAGE_FORMATS: ReadonlySet<SidecarOutput['format']> = new Set(['sup']);

/** Why a codec cannot be written, in the words a reason uses. */
function unwritable(codec: string): string {
  if (codec === 'dvd_subtitle') return 'VobSub (DVD) subtitles cannot be written to .idx/.sub';
  if (codec === 'dvb_subtitle') return 'DVB subtitles have no file format';
  return `${codec} subtitles cannot be written to a file`;
}

/**
 * `<video name>.<language>[.forced][.sdh].<ext>`: the language as its two-letter code when it has
 * one (`en`, `de`), else three letters; none when the track has no language.
 */
export function sidecarFileName(
  videoPath: string,
  track: { language: string | null; forced: boolean; sdh: boolean },
  ext: string,
): string {
  const base = basename(videoPath, extname(videoPath));
  const parts = [base];
  if (track.language !== null) parts.push(reasonTag(track));
  if (track.forced) parts.push('forced');
  if (track.sdh) parts.push('sdh');
  return [...parts, ext].join('.');
}

/** The node over an injected existence check (tests need no files). */
export function createExtractSubtitles(exists: Exists) {
  return defineNode({
    type: 'core:extract-subtitles',
    version: 1,
    kind: 'action',
    inputs: [filePort],
    outputs: [filePort],
    title: 'Extract subtitles to files',
    description:
      'Writes subtitle tracks as files next to the video (Example.en.srt, Example.en.forced.srt), named so Jellyfin and Plex find them. Can remove the tracks from the file.',
    icon: 'captions',
    onNodeSettings: ['languages', 'removeFromFile'],
    settings: z.object({
      languages: z
        .array(LanguageCodeSchema)
        .default([])
        .describe('Languages to extract (empty: all)'),
      tracks: z
        .enum(['all', 'forced', 'not-forced', 'default'])
        .default('all')
        .describe('Which tracks: all, only forced, all but forced, or only the default'),
      imageSubtitles: z.boolean().default(false).meta({
        description: 'Image subtitles too',
        help: 'Also write Blu-ray (PGS) tracks, as .sup files. DVD subtitles cannot be written.',
      }),
      removeFromFile: z.boolean().default(false).meta({
        description: 'Remove from the file',
        help: 'Take the written tracks out of the video.',
      }),
      ifExists: z
        .enum(['keep', 'replace'])
        .default('keep')
        .describe(
          'When the file is already there: keep it (the track stays in the video) or replace it (the old file goes to the recycle folder)',
        ),
    }),
    async build(ctx, s) {
      const model = copyModel(ctx.model);
      const outputs: SidecarOutput[] = [...(ctx.model.sidecarOutputs ?? [])];
      const taken = new Map(outputs.map((o) => [o.file, `subtitle #${o.sourceIndex}`]));
      const dir = dirname(ctx.file.path);
      const written: string[] = [];
      const skipped: { track: string; reason: string }[] = [];
      const subtitles = model.streams
        .filter((p) => p.keep && p.type === 'subtitle' && !isExtraStream(p))
        .sort((a, b) => a.sourceIndex - b.sourceIndex);
      for (const stream of subtitles) {
        const track = `subtitle #${stream.sourceIndex}`;
        const skip = (reason: string) => skipped.push({ track, reason });
        const source = ctx.probe.streams.find((p) => p.index === stream.sourceIndex);
        if (source === undefined) continue;
        if (s.languages.length > 0 && !matchesLanguage(stream, s.languages)) {
          skip(`language ${reasonTag(stream)} not selected`);
          continue;
        }
        if (s.tracks === 'forced' && !stream.forced) {
          skip('not forced');
          continue;
        }
        if (s.tracks === 'not-forced' && stream.forced) {
          skip('forced');
          continue;
        }
        if (s.tracks === 'default' && !stream.default) {
          skip('not the default track');
          continue;
        }
        if (outputs.some((o) => o.sourceIndex === stream.sourceIndex)) {
          skip('already written by an earlier node');
          continue;
        }
        const format = sidecarFormatOf(source.codec);
        if (format === null) {
          skip(unwritable(source.codec));
          continue;
        }
        if (IMAGE_FORMATS.has(format.format) && !s.imageSubtitles) {
          skip('an image subtitle (PGS); image subtitles are off');
          continue;
        }
        const label = {
          language: stream.language,
          forced: stream.forced,
          sdh: stream.dispositions.includes('hearing_impaired'),
        };
        const file = sidecarFileName(ctx.file.path, label, format.ext);
        if (!isPlainFileName(file)) {
          skip(`${file} is not a usable file name`);
          continue;
        }
        const earlier = taken.get(file);
        if (earlier !== undefined) {
          skip(`${file} is already written from ${earlier}`);
          continue;
        }
        const there = await exists(join(dir, file));
        if (there && s.ifExists === 'keep') {
          skip(`${file} is already there`);
          continue;
        }
        taken.set(file, track);
        outputs.push({
          sourceIndex: stream.sourceIndex,
          file,
          codec: format.codec,
          format: format.format,
          ifExists: s.ifExists,
          label: { ...label, codec: source.codec },
        });
        if (s.removeFromFile) {
          stream.keep = false;
          stream.dropReason = `extracted to ${file}`;
        }
        written.push(`${file} (${track}${there ? ', replacing the file there' : ''})`);
      }
      const pieces = [
        written.length > 0
          ? `write ${written.join(', ')}${s.removeFromFile ? '; remove the tracks from the file' : ''}`
          : 'no subtitle file to write',
        ...skipped.map((k) => `skipped ${k.track}: ${k.reason}`),
      ];
      return {
        model: written.length > 0 ? { ...model, sidecarOutputs: outputs } : ctx.model,
        reason: pieces.join('; '),
        findings: {
          written: outputs.slice(outputs.length - written.length).map((o) => o.file),
          skipped,
        },
      };
    },
  });
}

/** The registered node: existence checked on the real file system. */
export const extractSubtitles = createExtractSubtitles((path) => nodeFsOps.exists(path));
