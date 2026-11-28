import type { WhatsNewOutput } from '@transcoda/contract';
import type { RefObject } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { ReleaseList } from './ReleaseList.tsx';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The release notes bundled with the running version. `onlyUnseen` (the top bar's entry): just the
 * releases new to this person; otherwise (Settings → About) the last few, seen or not. Closing it
 * is what marks them seen (the caller's `onClose`).
 */
export function WhatsNewDialog({
  open,
  status,
  onlyUnseen,
  onClose,
  returnFocusTo,
}: {
  open: boolean;
  status: WhatsNewOutput;
  onlyUnseen: boolean;
  onClose(): void;
  returnFocusTo?: RefObject<HTMLElement | null> | HTMLElement | null;
}) {
  const releases = onlyUnseen ? status.releases.slice(0, status.unseen) : status.releases;
  const newest = releases[0]?.version ?? status.current;
  return (
    <Dialog
      open={open}
      title={`What's new in Transcoda ${newest}`}
      onClose={onClose}
      wide
      returnFocusTo={returnFocusTo ?? null}
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose} data-autofocus>
          Done
        </button>
      }
    >
      <div className="whats-new">
        {onlyUnseen && releases.length > 1 ? (
          <p className="muted">{`${plural(releases.length, 'release')} since you last looked.`}</p>
        ) : null}
        <ReleaseList releases={releases} updated />
        <p className="muted">
          Older releases:{' '}
          <a href={status.changelogUrl} target="_blank" rel="noreferrer" className="link-muted">
            full changelog on GitHub
          </a>
        </p>
      </div>
    </Dialog>
  );
}
