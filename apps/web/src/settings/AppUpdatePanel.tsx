import type { AppUpdateOutput } from '@transcoda/contract';
import { useRef } from 'react';
import { GroupLabel } from '../components/Headings.tsx';
import { Icon } from '../components/Icon.tsx';
import { useToast } from '../components/Toast.tsx';
import { copyShortcut, copyText } from '../lib/clipboard.ts';
import { ReleaseList } from './ReleaseList.tsx';

export const UPDATE_COMMAND = 'docker compose pull transcoda && docker compose up -d transcoda';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * About's update notice: which release is out, the command that updates a compose install (copy),
 * and the notes of every version since the running one. Notice only: Transcoda never updates
 * itself. Shown only when the server's background check found a newer release.
 */
export function AppUpdatePanel({ status }: { status: AppUpdateOutput }) {
  const toast = useToast();
  const pre = useRef<HTMLPreElement>(null);
  const update = status.update;
  if (update === null) return null;

  async function copy() {
    // On plain http there may be no way to write the clipboard: then the command is selected.
    const result = await copyText(UPDATE_COMMAND, pre.current);
    if (result === 'copied') toast.success('Copied');
    else if (result === 'selected') toast.info(`Selected. Press ${copyShortcut()} to copy.`);
    else toast.info(`Select the command and press ${copyShortcut()} to copy.`);
  }

  return (
    <section className="panel app-update" aria-labelledby="app-update-h">
      <div className="app-update-head">
        <span className="app-update-icon" aria-hidden="true">
          <Icon name="download" size={16} />
        </span>
        <div>
          <h2 id="app-update-h">Transcoda {update.version} is available</h2>
          <p className="muted">
            You have {status.current}.{' '}
            <a href={update.url} target="_blank" rel="noreferrer" className="link-muted">
              Release on GitHub
            </a>
          </p>
        </div>
      </div>
      <div className="app-update-how">
        <p className="muted">With Docker Compose, in the folder of your compose file:</p>
        <div className="app-update-command">
          <pre ref={pre} className="mono">
            {UPDATE_COMMAND}
          </pre>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void copy()}>
            <Icon name="copy" size={14} />
            Copy
          </button>
        </div>
        <p className="faint">On Unraid or TrueNAS, update the app from its page there.</p>
      </div>
      {update.releases.length > 0 ? (
        <div className="app-update-notes">
          <GroupLabel>What's new</GroupLabel>
          <ReleaseList releases={update.releases} />
          {update.olderReleases > 0 ? (
            <p className="muted">
              {plural(update.olderReleases, 'older version')} since yours:{' '}
              <a href={update.changelogUrl} target="_blank" rel="noreferrer" className="link-muted">
                full changelog on GitHub
              </a>
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
