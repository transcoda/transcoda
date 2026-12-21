import type { UserLinkIssued } from '@transcoda/contract';
import { useId, useRef, useState } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { copyShortcut, copyText } from '../../lib/clipboard.ts';
import { fmtWhen } from '../../lib/time.ts';

/** The address a link opens: this server's origin and the link's path (`/invite#…`). */
export function linkUrl(path: string): string {
  return `${window.location.origin}${path}`;
}

/**
 * A link just issued, shown this once: the server keeps only its hash. Copy, or select it where
 * the clipboard can't be written (plain http); "I've saved it" closes it.
 */
export function LinkReveal({ issued, onDone }: { issued: UserLinkIssued; onDone(): void }) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const url = linkUrl(issued.link.path);
  const { username } = issued.user;
  const reset = issued.link.kind === 'reset';
  const sso = issued.link.method === 'sso';

  async function onCopy() {
    const result = await copyText(url, ref.current);
    setCopied(result === 'copied');
    setCopyHint(
      result === 'copied'
        ? null
        : result === 'selected'
          ? `Selected. Press ${copyShortcut()} to copy.`
          : `Select the link and press ${copyShortcut()} to copy.`,
    );
  }

  return (
    <section className="reveal" aria-labelledby={`${id}-head`}>
      <div className="sr-only" role="status" aria-live="polite">
        {copied ? 'Copied' : ''}
      </div>
      <div className="reveal-head">
        <Icon name="check" size={20} />
        <h3 id={`${id}-head`}>
          {sso && reset
            ? `Single sign-on link for ${username}`
            : reset
              ? `Password reset link for ${username}`
              : `Invite link for ${username}`}
        </h3>
        <span className="reveal-warn">Copy it now. It won't be shown again.</span>
      </div>
      <div className="reveal-row">
        <code ref={ref} className="reveal-token">
          {url}
        </code>
        <button type="button" className="btn btn-ink btn-lg" onClick={() => void onCopy()}>
          <Icon name="copy" size={16} />
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn btn-ink-outline btn-lg" onClick={onDone}>
          I've saved it
        </button>
      </div>
      <p className="reveal-hint" role="status">
        {copyHint}
      </p>
      <div className="reveal-meta">
        {`works once · expires ${fmtWhen(issued.link.expiresAt)}`}
        {sso ? ' · links their single sign-on, no password' : ''}
        {reset ? ' · signs them out everywhere else' : ''}
        {issued.link.revokeTokens ? ' · revokes their API tokens' : ''}
      </div>
    </section>
  );
}
