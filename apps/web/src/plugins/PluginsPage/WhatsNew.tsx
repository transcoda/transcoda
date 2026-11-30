import { type RefObject, useId } from 'react';
import { Dialog } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { compareVersions } from './CatalogSection.tsx';
import type { Version } from './InstallDialog.tsx';
import { webLink } from './plugin-text.ts';

type Note = Version['notes'][number];

const HEADINGS: Record<Exclude<Note['type'], 'breaking'>, string> = {
  new: 'New',
  improved: 'Improved',
  fixed: 'Fixed',
};

/**
 * The catalog versions "What's new" shows: for an update, every version after the installed one
 * up to the offered one (a newer pre-release is not what the update installs), newest first; for
 * the installed version, that version alone.
 */
export function notesVersions(
  versions: readonly Version[],
  installed: string,
  update: string | null,
): Version[] {
  if (update === null) return versions.filter((v) => v.version === installed);
  return versions
    .filter(
      (v) => compareVersions(v.version, installed) > 0 && compareVersions(v.version, update) <= 0,
    )
    .sort((a, b) => compareVersions(b.version, a.version));
}

/** Whether a version has anything to show: notes or a release page. */
export function hasNotes(v: Version | undefined): boolean {
  return v !== undefined && (v.notes.length > 0 || webLink(v.releaseUrl) !== null);
}

function VersionNotes({ title, v, one }: { title: string; v: Version; one: boolean }) {
  const id = useId();
  const breaking = v.notes.filter((n) => n.type === 'breaking');
  const link = webLink(v.releaseUrl);
  return (
    <section className="whats-new-version" aria-labelledby={one ? undefined : id}>
      {one ? null : (
        <h3 id={id} className="mono">
          {v.version}
        </h3>
      )}
      {breaking.length > 0 ? (
        <div className="alert alert-warning whats-new-breaking" role="note">
          <Icon name="alert" size={16} round />
          <div>
            <h4>Breaking changes</h4>
            <ul>
              {breaking.map((n) => (
                <li key={n.text}>{n.text}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
      {(['new', 'improved', 'fixed'] as const).map((type) => {
        const notes = v.notes.filter((n) => n.type === type);
        if (notes.length === 0) return null;
        return (
          <div key={type} className="whats-new-group">
            <h4>{HEADINGS[type]}</h4>
            <ul>
              {notes.map((n) => (
                <li key={n.text}>{n.text}</li>
              ))}
            </ul>
          </div>
        );
      })}
      {link ? (
        <a href={link} target="_blank" rel="noopener noreferrer">
          {`${title} ${v.version} on GitHub`}
        </a>
      ) : v.notes.length === 0 ? (
        <p>No notes for this version.</p>
      ) : null}
    </section>
  );
}

/**
 * What changed in a plugin: the release notes the catalog carries for the update's versions
 * (newest first), or for the installed version. Breaking changes lead each version in a warning
 * block; then New, Improved, Fixed; then the version's release page. A version without notes (an
 * older catalog) shows only the release page.
 */
export function WhatsNew({
  title,
  installed,
  update,
  versions,
  onClose,
  returnFocusTo,
}: {
  title: string;
  installed: string;
  /** The version the update installs; null: show the installed version's notes. */
  update: string | null;
  versions: readonly Version[];
  onClose(): void;
  returnFocusTo?: RefObject<HTMLElement | null>;
}) {
  const shown = notesVersions(versions, installed, update);
  const one = update === null;
  return (
    <Dialog
      open
      // The footer's Close is the one way out (and Escape): two "Close" buttons would read twice.
      showClose={false}
      title={one ? `${title} ${installed}` : `What's new in ${title} ${update}`}
      returnFocusTo={returnFocusTo ?? null}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-secondary" data-autofocus onClick={onClose}>
          Close
        </button>
      }
    >
      {!one && shown.length > 1 ? <p>{`Changes since ${installed}, newest first.`}</p> : null}
      {shown.map((v) => (
        <VersionNotes key={v.version} title={title} v={v} one={one || shown.length === 1} />
      ))}
      {shown.length === 0 ? <p>No notes for this version.</p> : null}
    </Dialog>
  );
}
