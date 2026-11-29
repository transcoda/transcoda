import type { KeyboardEvent, ReactNode } from 'react';

import { KIND_WORD } from '../../components/Chips.tsx';
import { Icon } from '../../components/Icon.tsx';
import type { NodeRef } from '../../editor/trace/TraceCanvas.tsx';
import type { StopView, WalkStop } from '../../editor/trace/trace-walk.ts';
import { cutText, trackLines } from './trace-input-text.ts';

const num = new Intl.NumberFormat('en-US');

/** Keys that step through the walk while focus is in the trace panel (not in a text field). */
function stepKey(e: KeyboardEvent): 'prev' | 'next' | 'first' | 'last' | null {
  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  const t = e.target as HTMLElement;
  if (t.closest('input, textarea, select, [contenteditable="true"]')) return null;
  switch (e.key) {
    case 'ArrowLeft':
      return 'prev';
    case 'ArrowRight':
      return 'next';
    case 'Home':
      return 'first';
    case 'End':
      return 'last';
    default:
      return null;
  }
}

/** One part of a stop: a mono label over its lines. */
function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="trace-stop-part">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Keys and values, each in mono: findings, settings. */
function Pairs({ items }: { items: readonly { key: string; value: string }[] }) {
  return (
    <dl className="trace-stop-findings">
      {items.map((f) => (
        <div key={f.key}>
          <dt className="mono">{f.key}</dt>
          <dd className="mono">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The tracks and settings the node got, when its entry records them (newer traces). */
function RecordedInput({ input }: { input: NonNullable<StopView['input']> }) {
  return (
    <>
      {input.tracks && (
        <div className="trace-stop-group">
          <p className="trace-stop-sub">Tracks</p>
          {input.tracks.length === 0 && input.tracksCut === 0 ? (
            <p className="is-quiet">No tracks</p>
          ) : (
            <ul className="trace-stop-tracks">
              {trackLines(input.tracks).map((line) => (
                <li key={line.key}>{line.text}</li>
              ))}
            </ul>
          )}
          {input.tracksCut > 0 && (
            <p className="is-quiet">{cutText(input.tracksCut, 'track', 'tracks')}</p>
          )}
        </div>
      )}
      {input.settings && (input.settings.length > 0 || input.settingsCut > 0) && (
        <div className="trace-stop-group">
          <p className="trace-stop-sub">Settings</p>
          <Pairs items={input.settings} />
          {input.settingsCut > 0 && (
            <p className="is-quiet">{cutText(input.settingsCut, 'setting', 'settings')}</p>
          )}
        </div>
      )}
    </>
  );
}

/** What the trace holds for the selected stop: input, decision, findings and output. */
function StopDetail({ view, output }: { view: StopView; output: readonly string[] }) {
  const kind = view.kind ?? 'unknown';
  return (
    <>
      <h3 className="trace-stop-title">
        {KIND_WORD[kind as keyof typeof KIND_WORD] && (
          <span className={`job-step-kind kind-${kind}`}>
            {KIND_WORD[kind as keyof typeof KIND_WORD]}
          </span>
        )}
        <span>{view.title}</span>
        {view.plugin ? (
          <>
            <Icon name="plug" size={13} />
            <span className="sr-only">(plugin)</span>
          </>
        ) : null}
      </h3>
      {view.dataNode && (
        <p className="trace-stop-note">A data node: no file passes it, it gives values.</p>
      )}
      {(view.within || view.retried) && (
        <p className="trace-stop-meta">
          {[view.within && `In ${view.within}`, view.retried && `Attempt ${view.attempt}`]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      <dl className="trace-stop-parts">
        <Part label="Input">
          {view.dataNode ? (
            view.data.length === 0 &&
            !view.input?.settings?.length && <p className="is-quiet">No inputs</p>
          ) : (
            <p>
              {view.from
                ? `From ${view.from.title}${view.from.port ? ` · ${view.from.port}` : ''}`
                : 'The file entered the workflow here'}
            </p>
          )}
          {view.data.map((d) => (
            <p key={`${d.input}#${d.from}`}>
              {`${d.input} from ${d.from}: `}
              <span className="mono">{d.value ?? 'not evaluated'}</span>
            </p>
          ))}
          {view.input && <RecordedInput input={view.input} />}
        </Part>
        <Part label="Decision">
          {view.took && <p>{`Left by ${view.took}`}</p>}
          {view.notRun !== null ? (
            <p className="is-quiet">{`Didn't run: ${view.notRun}`}</p>
          ) : (
            <p className={view.reason === null ? 'is-quiet' : 'trace-stop-reason'}>
              {view.reason ?? 'The trace has no entry for this node.'}
            </p>
          )}
        </Part>
        {view.findings.length > 0 && (
          // A data node's findings are the values it put out on its outputs.
          <Part label={view.dataNode ? 'Output' : 'Findings'}>
            <Pairs items={view.findings} />
          </Part>
        )}
        {view.notRun === null && !view.dataNode && (
          <Part label="Output">
            {output.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <p>{view.to ? `On to ${view.to.title}` : 'The file left the workflow here'}</p>
          </Part>
        )}
      </dl>
    </>
  );
}

/**
 * The trace panel's step-through: Previous and Next walk the job's path node by node (the
 * arrow keys too, and Home and End, while focus is in the panel), selecting each node on the canvas
 * and in the steps list; beside the canvas, what the trace recorded for the selected node.
 */
export function TraceStepper({
  stops,
  position,
  view,
  output,
  offPath,
  onMove,
  children,
}: {
  stops: readonly WalkStop[];
  /** The selected stop; -1 when nothing on the walk is selected. */
  position: number;
  view: StopView | null;
  /** What the selected node changed, in the steps list's words (and a video's output); [] for nothing. */
  output: readonly string[];
  /** A node off the walk is selected (a data node, a branch not taken): its title. */
  offPath: string | null;
  onMove(index: number, ref: NodeRef): void;
  /** The canvas. */
  children: ReactNode;
}) {
  const total = stops.length;
  const move = (i: number) => {
    const stop = stops[i];
    if (stop) onMove(i, stop.ref);
  };
  const prev = () => move(position <= 0 ? 0 : position - 1);
  const next = () => move(position < 0 ? 0 : Math.min(total - 1, position + 1));
  const onKeyDown = (e: KeyboardEvent) => {
    const key = total > 0 ? stepKey(e) : null;
    if (!key) return;
    e.preventDefault();
    if (key === 'prev') prev();
    else if (key === 'next') next();
    else move(key === 'first' ? 0 : total - 1);
  };
  const where =
    position >= 0
      ? `Step ${num.format(position + 1)} of ${num.format(total)}`
      : `${num.format(total)} ${total === 1 ? 'step' : 'steps'}`;
  return (
    // The keys act on the whole panel: the buttons, the canvas's node cards and the detail.
    <section className="panel trace-panel" aria-label="Workflow trace" onKeyDown={onKeyDown}>
      <div className="trace-walk-bar">
        <h2 className="section-h2">Path taken</h2>
        {total > 0 && (
          <>
            <span className="section-count" aria-live="polite">
              {where}
            </span>
            <div className="trace-walk-nav">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={position <= 0}
                aria-keyshortcuts="ArrowLeft"
                onClick={prev}
              >
                <Icon name="chevron-left" size={16} />
                Previous
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={position === total - 1}
                aria-keyshortcuts="ArrowRight"
                onClick={next}
              >
                Next
                <Icon name="chevron-right" size={16} />
              </button>
            </div>
          </>
        )}
      </div>
      <div className="trace-walk-body">
        <div className="trace-walk-canvas">{children}</div>
        <aside className="trace-stop" aria-label="Selected node">
          {view ? (
            <StopDetail view={view} output={output} />
          ) : offPath ? (
            <>
              <h3 className="trace-stop-title">{offPath}</h3>
              <p className="trace-stop-note">Not on the path this file took.</p>
            </>
          ) : (
            <p className="trace-stop-note">
              {total > 0
                ? 'Press Next or pick a node to see what it got, what it decided and what it passed on. The arrow keys step too.'
                : 'Nothing on the path yet.'}
            </p>
          )}
        </aside>
      </div>
    </section>
  );
}
