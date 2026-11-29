import type {
  SavingRange,
  SavingsClass,
  SavingsEstimate,
  SavingsResult,
  StatCount,
} from '@transcoda/contract';
import { useId, useState } from 'react';
import { Disclosure } from '../../components/Disclosure.tsx';
import { SectionHeading } from '../../components/Headings.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ListboxSelect } from '../../components/ListboxSelect.tsx';
import { Loading } from '../../components/Loading.tsx';
import { fmtBytes } from '../../lib/bytes.ts';
import { fmtAgo } from '../../lib/time.ts';
import { shortCodec } from '../probe-facts.ts';
import { filesText, RESOLUTIONS } from './labels.ts';
import { useSavings } from './use-savings.ts';

const num = new Intl.NumberFormat('en-US');

/** A size that may be negative (an encode that grows the files): "−1.2 GB". */
export function signedBytes(n: number): string {
  return n < 0 ? `−${fmtBytes(-n)}` : fmtBytes(n);
}

/** "120 GB to 180 GB"; one figure when both ends round to the same. */
export function rangeText(r: SavingRange): string {
  const low = signedBytes(r.low);
  const high = signedBytes(r.high);
  return low === high ? low : `${low} to ${high}`;
}

/** The output size as a share of the source's, the middle half of the results: "40–60%". */
export function ratioText(r: NonNullable<SavingsClass['ratio']>): string {
  const low = Math.round(r.low * 100);
  const high = Math.round(r.high * 100);
  return low === high ? `${low}%` : `${low}–${high}%`;
}

/** "H.264 · 1080p". */
function sourceText(c: SavingsClass): string {
  const size = c.resolution === null ? 'unknown size' : (RESOLUTIONS[c.resolution] ?? c.resolution);
  return `${shortCodec('video', c.sourceCodec)} · ${size}`;
}

function Progress({ estimate }: { estimate: SavingsEstimate }) {
  const { done, total } = estimate.progress;
  const percent = total > 0 ? Math.floor((done / total) * 100) : 0;
  return (
    <div className="savings-progress">
      <div
        className="savings-progress-bar"
        role="progressbar"
        aria-label="Estimate progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span className="savings-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <p className="stats-note">
        {`Walking ${estimate.workflow.name} v${estimate.workflow.version} over the files: ${num.format(done)} of ${num.format(total)}`}
      </p>
    </div>
  );
}

interface CountRow {
  key: string;
  label: string;
  count: StatCount;
  /** Not part of the range: muted. */
  aside?: boolean;
}

/** Where each file landed, every listed file in exactly one row; empty rows are left out. */
function Counts({ result }: { result: SavingsResult }) {
  const notEnough = {
    files: result.encode.files - result.estimated.files,
    bytes: result.encode.bytes - result.estimated.bytes,
  };
  const rows: CountRow[] = [
    { key: 'estimated', label: 'Would encode: estimated', count: result.estimated },
    {
      key: 'not-enough',
      label: 'Would encode: not enough results yet',
      count: notEnough,
      aside: true,
    },
    {
      key: 'tracks',
      label: 'Would change tracks only: not estimated',
      count: result.tracksOnly,
      aside: true,
    },
    { key: 'keep', label: 'Would not replace', count: result.noReplace, aside: true },
    {
      key: 'processed',
      label: 'Already processed by this workflow',
      count: result.alreadyProcessed,
      aside: true,
    },
    { key: 'unknown', label: 'Could not tell', count: result.unknown, aside: true },
    { key: 'unread', label: 'Not read yet', count: result.unread, aside: true },
  ].filter((r) => r.count.files > 0);
  return (
    <table className="stats-table savings-counts" aria-label="Files by what the workflow would do">
      <thead>
        <tr>
          <th scope="col">
            <span className="sr-only">What it would do</span>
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
        {rows.map((r) => (
          <tr key={r.key} className={r.aside ? 'is-aside' : undefined}>
            <th scope="row" className="stats-name">
              {r.label}
            </th>
            <td className="stats-num">{num.format(r.count.files)}</td>
            <td className="stats-num">{fmtBytes(r.count.bytes)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One row per kind of file it would encode: what it rests on, and its range or why none. */
function Classes({ result }: { result: SavingsResult }) {
  return (
    <table className="stats-table savings-classes" aria-label="Likely saving by kind of file">
      <thead>
        <tr>
          <th scope="col">Source and encode</th>
          <th scope="col" className="stats-num savings-wide">
            Results
          </th>
          <th scope="col" className="stats-num">
            Output size
          </th>
          <th scope="col" className="stats-num savings-wide">
            Files
          </th>
          <th scope="col" className="stats-num">
            Likely saving
          </th>
        </tr>
      </thead>
      <tbody>
        {result.classes.map((c) => (
          <tr
            key={`${c.sourceCodec}|${c.resolution}|${c.encoder}|${c.settings.join(',')}`}
            className={c.saving ? undefined : 'is-aside'}
          >
            <th scope="row" className="stats-name">
              <span className="savings-class">{`${sourceText(c)} → ${c.encoder}`}</span>
              <span className="savings-settings">{c.settings.join(' · ')}</span>
            </th>
            <td className="stats-num savings-wide">{num.format(c.results)}</td>
            <td className="stats-num">{c.ratio ? ratioText(c.ratio) : '—'}</td>
            <td className="stats-num savings-wide">{num.format(c.files)}</td>
            <td className="stats-num">
              {c.saving
                ? rangeText(c.saving)
                : `Not enough results yet (${c.results} of ${result.minResults})`}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Why there is no range, in a sentence. */
function noRangeText(result: SavingsResult): string {
  if (result.encode.files === 0) return 'It would encode none of these files now.';
  return `None of the ${filesText(result.encode.files)} it would encode has ${result.minResults} measured results of its kind yet. Test encodes and real runs add results.`;
}

function Result({ estimate, result }: { estimate: SavingsEstimate; result: SavingsResult }) {
  const name = `${estimate.workflow.name} v${estimate.workflow.version}`;
  const kinds = result.classes.length;
  return (
    <div className="savings-result">
      {result.saving ? (
        <div className="savings-figure">
          <span className="stat-label">Likely saving · estimate</span>
          <span className="savings-range">{rangeText(result.saving)}</span>
          <span className="stat-sub">
            {`if ${name} ran on these files now; about ${signedBytes(result.saving.middle)} in the middle`}
          </span>
        </div>
      ) : (
        <p className="savings-none">{noRangeText(result)}</p>
      )}
      {result.saving ? (
        <p className="stats-note">
          {`From ${filesText(result.estimated.files)} (${fmtBytes(result.estimated.bytes)}) it would encode, sized by ${num.format(result.measured)} measured results. ` +
            'Each range is the middle half of the output sizes measured for the same kind of file: the same source codec and resolution, the same encoder and settings, ' +
            `with at least ${result.minResults} results. A size gate before the replace is applied. Files without enough results, track-only changes and files it could not tell about are not in the range.`}
        </p>
      ) : null}
      <Counts result={result} />
      {result.unknownReasons.length > 0 ? (
        <ul className="savings-reasons" aria-label="Why it could not tell">
          {result.unknownReasons.map((r) => (
            <li key={r.reason}>{`${filesText(r.files)}: ${r.reason}`}</li>
          ))}
        </ul>
      ) : null}
      {kinds > 0 ? (
        <Disclosure
          title="By kind of file"
          meta={`${kinds} ${kinds === 1 ? 'kind' : 'kinds'}`}
          className="savings-kinds"
        >
          <Classes result={result} />
        </Disclosure>
      ) : null}
      {estimate.finishedAt ? (
        <p className="stats-note savings-when">
          {`Estimated ${fmtAgo(estimate.finishedAt)}. It does not follow later changes: estimate again to see them.`}
        </p>
      ) : null}
    </div>
  );
}

function Outcome({ estimate }: { estimate: SavingsEstimate }) {
  if (estimate.state === 'running') return <Progress estimate={estimate} />;
  if (estimate.state === 'failed') {
    return (
      <div className="alert alert-danger" role="alert">
        <Icon name="cross" round />
        <span>{`The estimate failed: ${estimate.error ?? 'unknown error'}`}</span>
      </div>
    );
  }
  if (estimate.state === 'canceled') {
    const { done, total } = estimate.progress;
    return (
      <p className="stats-note">{`Stopped after ${num.format(done)} of ${filesText(total)}.`}</p>
    );
  }
  return estimate.result ? <Result estimate={estimate} result={estimate.result} /> : null;
}

/**
 * The statistics page's "Likely savings": pick a workflow, estimate in the background, and read
 * the range it gives with what it rests on. Nothing is encoded or read from disk for it; the
 * server walks the workflow on the stored probes (docs/likely-savings.md).
 */
export function LikelySavings({ libraryId }: { libraryId: string }) {
  const s = useSavings(libraryId);
  const [picked, setPicked] = useState<string | null>(null);
  const noteId = useId();
  const estimate = s.data?.estimate ?? null;
  const workflows = s.data?.workflows ?? [];
  const running = estimate?.state === 'running';
  const chosen =
    workflows.find((w) => w.id === picked) ??
    workflows.find((w) => w.id === estimate?.workflow.id) ??
    workflows[0];

  return (
    <section className="stats-section" aria-labelledby="stats-savings">
      <SectionHeading
        id="stats-savings"
        note="About how much space a workflow would save if it ran on these files now. Nothing is encoded or read from disk for it: it walks the workflow on what Transcoda last read of each file, and sizes the files it would encode by results it measured before."
      >
        Likely savings
      </SectionHeading>
      <div className="panel stats-savings">
        {!s.data ? (
          s.error ? (
            <p className="stats-empty">Could not load the estimate.</p>
          ) : (
            <Loading label="Loading…" />
          )
        ) : workflows.length === 0 ? (
          <p className="stats-empty">No workflow yet. Make one to estimate what it would save.</p>
        ) : (
          <form
            className="savings-controls"
            onSubmit={(e) => {
              e.preventDefault();
              if (chosen) void s.start(chosen.id);
            }}
            aria-describedby={noteId}
          >
            <div className="savings-workflow">
              <ListboxSelect
                label="Workflow"
                visibleLabel
                value={chosen?.id ?? ''}
                options={workflows.map((w) => ({
                  value: w.id,
                  label: `${w.name} v${w.version}${w.feeds ? ' (feeds this library)' : ''}`,
                }))}
                onChange={setPicked}
                disabled={running}
              />
            </div>
            {running ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void s.cancel()}
                disabled={s.busy}
              >
                Stop
              </button>
            ) : (
              <button type="submit" className="btn btn-secondary" disabled={s.busy}>
                {estimate ? 'Estimate again' : 'Estimate'}
              </button>
            )}
            <p id={noteId} className="sr-only">
              The estimate runs in the background; this page follows it.
            </p>
          </form>
        )}
        {s.failure ? (
          <div className="alert alert-danger" role="alert">
            <Icon name="cross" round />
            <span>{`Could not estimate: ${s.failure}`}</span>
          </div>
        ) : null}
        {estimate ? <Outcome estimate={estimate} /> : null}
      </div>
    </section>
  );
}
