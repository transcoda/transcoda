import type { Migration } from '../migrate.ts';

/** Codecs that hold pictures, not motion video (`PICTURE_CODECS` when this migration was written). */
const PICTURE_CODECS = "'mjpeg','png','bmp','gif','webp','tiff','jpegls'";

/** A stream (`s`, a row of `json_each` over the probe's streams) flagged as a picture. */
const FLAGGED = `(COALESCE(s.value ->> '$.attachedPic', 0) OR COALESCE(s.value ->> '$.imageTrack', 0)
  OR EXISTS (SELECT 1 FROM json_each(s.value, '$.dispositions') d WHERE d.value = 'still_image'))`;

/** The distinct values of `field` over the probe's streams of `type`, as a JSON array. */
const distinctOf = (probe: string, type: string, field: string): string =>
  `json((SELECT json_group_array(v) FROM (
    SELECT DISTINCT s.value ->> '$.${field}' AS v FROM json_each(${probe}, '$.streams') s
    WHERE s.value ->> '$.type' = '${type}')))`;

/**
 * The summary of a stored probe (an SQL expression over the column `probe`), NULL when the probe
 * is NULL or does not parse:
 * `{"video": {"codec", "width", "height", "hdr"} | null, "audioCodecs": [...],
 *   "audioLanguages": [...], "subtitleLanguages": [...]}`, the lists distinct, a language null
 * when untagged. `video` is the main video stream: the first one not flagged as a picture
 * (attached picture, image track, still image), a picture codec (cover art) only when there is
 * no other.
 */
export const probeSummarySql = (probe: string): string => `CASE
  WHEN json_valid(${probe}) AND json_type(${probe}, '$.streams') = 'array' THEN json_object(
    'video', json((SELECT json_object('codec', codec, 'width', width, 'height', height, 'hdr', hdr)
      FROM (SELECT s.value ->> '$.codec' AS codec, s.value ->> '$.width' AS width,
          s.value ->> '$.height' AS height, s.value ->> '$.hdr' AS hdr,
          CAST(s.key AS INTEGER) AS pos, ${FLAGGED} AS flagged
        FROM json_each(${probe}, '$.streams') s WHERE s.value ->> '$.type' = 'video')
      WHERE NOT flagged ORDER BY codec IN (${PICTURE_CODECS}), pos LIMIT 1)),
    'audioCodecs', ${distinctOf(probe, 'audio', 'codec')},
    'audioLanguages', ${distinctOf(probe, 'audio', 'language')},
    'subtitleLanguages', ${distinctOf(probe, 'subtitle', 'language')})
END`;

/**
 * `files.probe_summary` and `job_results.output_summary`: the few facts the library statistics
 * read from `files.last_probe` and `job_results.output_probe` ({@link probeSummarySql}), kept
 * beside them so a library's breakdown reads a hundred bytes a file instead of parsing every
 * stored probe (several kB each, with ffprobe's whole output). Backfilled for every row.
 *
 * Triggers keep them current on every write of the probe, by whatever path it comes. A later
 * migration that rebuilds `files` or `job_results` must create them again (this migration's test
 * checks they exist after all migrations).
 */
export const probeSummary: Migration = {
  version: 25,
  name: '0025_probe_summary',
  up(db) {
    db.exec(`
      ALTER TABLE files ADD COLUMN probe_summary TEXT;
      ALTER TABLE job_results ADD COLUMN output_summary TEXT;
      UPDATE files SET probe_summary = ${probeSummarySql('last_probe')}
        WHERE last_probe IS NOT NULL;
      UPDATE job_results SET output_summary = ${probeSummarySql('output_probe')}
        WHERE output_probe IS NOT NULL;

      CREATE TRIGGER files_probe_summary_insert AFTER INSERT ON files
      WHEN NEW.last_probe IS NOT NULL
      BEGIN
        UPDATE files SET probe_summary = ${probeSummarySql('NEW.last_probe')} WHERE id = NEW.id;
      END;

      CREATE TRIGGER files_probe_summary_update AFTER UPDATE OF last_probe ON files
      WHEN OLD.last_probe IS NOT NEW.last_probe
      BEGIN
        UPDATE files SET probe_summary = ${probeSummarySql('NEW.last_probe')} WHERE id = NEW.id;
      END;

      CREATE TRIGGER job_results_output_summary_insert AFTER INSERT ON job_results
      WHEN NEW.output_probe IS NOT NULL
      BEGIN
        UPDATE job_results SET output_summary = ${probeSummarySql('NEW.output_probe')}
        WHERE job_id = NEW.job_id;
      END;

      CREATE TRIGGER job_results_output_summary_update AFTER UPDATE OF output_probe ON job_results
      WHEN OLD.output_probe IS NOT NEW.output_probe
      BEGIN
        UPDATE job_results SET output_summary = ${probeSummarySql('NEW.output_probe')}
        WHERE job_id = NEW.job_id;
      END;
    `);
  },
};
