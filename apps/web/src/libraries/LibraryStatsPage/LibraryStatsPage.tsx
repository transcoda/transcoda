import type { LibraryStatsOutput, StatBucket, StatCount } from '@transcoda/contract';
import { useCallback, useId } from 'react';
import { useParams } from 'wouter';
import { api } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { GroupLabel, SectionHeading } from '../../components/Headings.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Loading } from '../../components/Loading.tsx';
import { NotFound } from '../../components/NotFound.tsx';
import { StatTile } from '../../components/StatTile.tsx';
import { useAsync } from '../../hooks/use-async.ts';
import { languageNameOf } from '../../jobs/plan-text.ts';
import { fmtBytes } from '../../lib/bytes.ts';
import { usePageTitle } from '../../lib/page-title.ts';
import { Crumbs } from '../Crumbs.tsx';
import { shortCodec } from '../probe-facts.ts';
import { useLibraryRefetch } from '../use-library-listing.ts';
import { LikelySavings } from './LikelySavings.tsx';
import { filesText, RESOLUTIONS } from './labels.ts';

const num = new Intl.NumberFormat('en-US');

const RANGES: Record<string, string> = {
  none: 'SDR',
  hdr10: 'HDR10',
  hlg: 'HLG',
  'dolby-vision': 'Dolby Vision',
};

/** "12%", "<1%" for a share that rounds to nothing but is not nothing. */
export function shareText(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return '0%';
  const pct = (part / whole) * 100;
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

interface Row extends StatCount {
  key: string;
  label: string;
  /** A row that is not a value of the breakdown ("No audio track"): muted, last. */
  aside?: boolean;
}

/**
 * One breakdown as a table: the value, a bar for its share of the files, the file count and the
 * size now. The bars are one neutral hue (a single measure: colour means nothing here), and every
 * number is written out, so the bar is never the only way to read it.
 */
function Breakdown({
  section,
  title,
  column,
  buckets,
  label,
  base,
  none,
}: {
  /** The id of the section's heading: the table's name is "Video Codec". */
  section: string;
  title: string;
  /** The first column's head: "Codec", "Language". */
  column: string;
  buckets: StatBucket[];
  label: (key: string | null) => string;
  /** The files a share is of. */
  base: number;
  /** Files without this kind of track, as a last muted row (left out at zero). */
  none?: { label: string; count: StatCount };
}) {
  const id = useId();
  const rows: Row[] = buckets.map((b) => ({ ...b, key: b.key ?? '', label: label(b.key) }));
  if (none && none.count.files > 0) {
    rows.push({ ...none.count, key: '\n none', label: none.label, aside: true });
  }
  return (
    <section className="panel stats-group" aria-labelledby={id}>
      <GroupLabel id={id}>{title}</GroupLabel>
      {rows.length === 0 ? (
        <p className="stats-empty">Nothing read yet.</p>
      ) : (
        <table className="stats-table" aria-labelledby={`${section} ${id}`}>
          <thead>
            <tr>
              {/* The group label above already names it; screen readers still get the column head. */}
              <th scope="col">
                <span className="sr-only">{column}</span>
              </th>
              <th scope="col" className="stats-share-head">
                Share
              </th>
              <th scope="col" className="stats-num">
                Files
              </th>
              <th scope="col" className="stats-num">
                Size
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const share = shareText(r.files, base);
              const width = base > 0 ? Math.min(100, (r.files / base) * 100) : 0;
              return (
                <tr key={r.key} className={r.aside ? 'is-aside' : undefined}>
                  <th scope="row" className="stats-name">
                    {r.label}
                  </th>
                  <td className="stats-share">
                    <span className="stats-bar" aria-hidden="true">
                      <span style={{ width: `${width}%` }} />
                    </span>
                    <span className="stats-pct">{share}</span>
                  </td>
                  <td className="stats-num">{num.format(r.files)}</td>
                  <td className="stats-num">{fmtBytes(r.bytes)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function StatsBody({ stats, libraryId }: { stats: LibraryStatsOutput; libraryId: string }) {
  const read = stats.total.files - stats.unread.files;
  const withVideo = read - stats.video.none.files;
  return (
    <>
      <ul className="stat-tiles stats-tiles" aria-label="Totals">
        <StatTile
          label="Files"
          value={num.format(stats.total.files)}
          sub={fmtBytes(stats.total.bytes)}
        />
        <StatTile
          label="Saved"
          value={fmtBytes(stats.replaced.savedBytes)}
          sub={`by replacing ${filesText(stats.replaced.files)}`}
          zero={stats.replaced.savedBytes === 0}
          className="has-accent-value"
        />
        {stats.unread.files > 0 ? (
          <StatTile
            label="Not read yet"
            value={num.format(stats.unread.files)}
            sub="Read when a workflow next runs on them"
          />
        ) : null}
      </ul>

      <LikelySavings libraryId={libraryId} />

      <section className="stats-section" aria-labelledby="stats-video">
        <SectionHeading
          id="stats-video"
          note="By each file's main video stream. Cover art and stills don't count."
        >
          Video
        </SectionHeading>
        <div className="stats-groups">
          <Breakdown
            section="stats-video"
            title="Codec"
            column="Codec"
            buckets={stats.video.codecs}
            label={(k) => (k === null ? 'Unknown' : shortCodec('video', k))}
            base={withVideo}
          />
          <Breakdown
            section="stats-video"
            title="Resolution"
            column="Resolution"
            buckets={stats.video.resolutions}
            label={(k) => (k === null ? 'Unknown size' : (RESOLUTIONS[k] ?? k))}
            base={withVideo}
          />
          <Breakdown
            section="stats-video"
            title="HDR"
            column="Range"
            buckets={stats.video.hdr}
            label={(k) => (k === null ? 'Unknown' : (RANGES[k] ?? k))}
            base={withVideo}
          />
        </div>
        {stats.video.none.files > 0 ? (
          <p className="stats-note">{`${filesText(stats.video.none.files)} without a video stream.`}</p>
        ) : null}
      </section>

      <section className="stats-section" aria-labelledby="stats-audio">
        <SectionHeading
          id="stats-audio"
          note="A file counts once under each codec and language it has a track in."
        >
          Audio
        </SectionHeading>
        <div className="stats-groups">
          <Breakdown
            section="stats-audio"
            title="Codec"
            column="Codec"
            buckets={stats.audio.codecs}
            label={(k) => (k === null ? 'Unknown' : shortCodec('audio', k))}
            base={read}
            none={{ label: 'No audio track', count: stats.audio.none }}
          />
          <Breakdown
            section="stats-audio"
            title="Language"
            column="Language"
            buckets={stats.audio.languages}
            label={languageNameOf}
            base={read}
            none={{ label: 'No audio track', count: stats.audio.none }}
          />
        </div>
      </section>

      <section className="stats-section" aria-labelledby="stats-subtitles">
        <SectionHeading id="stats-subtitles">Subtitles</SectionHeading>
        <div className="stats-groups">
          <Breakdown
            section="stats-subtitles"
            title="Language"
            column="Language"
            buckets={stats.subtitles.languages}
            label={languageNameOf}
            base={read}
            none={{ label: 'No subtitles', count: stats.subtitles.none }}
          />
        </div>
      </section>
    </>
  );
}

function LoadError({ what, error, onRetry }: { what: string; error: unknown; onRetry(): void }) {
  return (
    <div className="alert alert-danger" role="alert">
      <Icon name="cross" round />
      <span>{`Could not load ${what}: ${describeError(error).message}`}</span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

/**
 * A library's statistics: its files broken down by video codec, resolution and HDR, audio codec
 * and language, and subtitle language, with counts and sizes, from what Transcoda last read of
 * each file (nothing is read from disk for the page). It follows the library's jobs live.
 */
export function LibraryStatsPage() {
  const { id } = useParams<{ id: string }>();
  const library = useAsync(() => api.libraries.get({ id }), [id]);
  const stats = useAsync(() => api.libraries.stats({ id }), [id]);
  const reloadLibrary = library.reload;
  const reloadStats = stats.reload;
  const reload = useCallback(() => {
    reloadLibrary();
    reloadStats();
  }, [reloadLibrary, reloadStats]);
  useLibraryRefetch(id, reload);
  usePageTitle(library.data ? `Statistics · ${library.data.name}` : 'Statistics');

  if (!library.data) {
    if (library.error) {
      const failure = describeError(library.error);
      if (failure.code === 'NOT_FOUND') {
        return <NotFound what="library" backHref="/libraries" backLabel="Back to libraries" />;
      }
      return (
        <div className="page">
          <LoadError what="the library" error={library.error} onRetry={library.reload} />
        </div>
      );
    }
    return (
      <div className="page">
        <Loading />
      </div>
    );
  }
  const lib = library.data;

  return (
    <div className="page stats-page">
      <header className="library-head">
        <Crumbs
          crumbs={[
            { label: 'Libraries', href: '/libraries' },
            { label: lib.name, href: `/libraries/${encodeURIComponent(lib.id)}` },
            { label: 'Statistics', href: null },
          ]}
        />
        <div className="page-head">
          <h1>Statistics</h1>
          <p>{`What the files in ${lib.name} hold now, as Transcoda last read them.`}</p>
        </div>
      </header>
      {stats.data ? (
        stats.data.total.files === 0 ? (
          <p className="library-empty">No files yet. Scan the library to list its files.</p>
        ) : (
          <StatsBody stats={stats.data} libraryId={lib.id} />
        )
      ) : stats.error ? (
        <LoadError what="the statistics" error={stats.error} onRetry={stats.reload} />
      ) : (
        <Loading label="Loading statistics…" />
      )}
    </div>
  );
}
