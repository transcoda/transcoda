import type { WorkerAdded } from '@transcoda/contract';
import { useId, useRef, useState } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { copyShortcut, copyText } from '../../lib/clipboard.ts';
import { composeSnippet } from './compose.ts';
import { PlainHttpWarning } from './WorkerDialogs.tsx';

type Copied = 'token' | 'compose' | null;

/**
 * A worker just added, with its token shown this once (the server keeps only its hash) and a
 * compose file to start it. Copy either, or select it where the clipboard can't be written (plain
 * http); "I've saved it" closes it.
 */
export function WorkerReveal({
  added,
  serverVersion,
  onDone,
}: {
  added: WorkerAdded;
  serverVersion: string;
  onDone(): void;
}) {
  const id = useId();
  const [copied, setCopied] = useState<Copied>(null);
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const tokenRef = useRef<HTMLElement>(null);
  const composeRef = useRef<HTMLPreElement>(null);
  const compose = composeSnippet({
    name: added.worker.name,
    token: added.token,
    serverUrl: window.location.origin,
    version: serverVersion,
  });

  async function onCopy(what: 'token' | 'compose') {
    const result = await copyText(
      what === 'token' ? added.token : compose,
      what === 'token' ? tokenRef.current : composeRef.current,
    );
    setCopied(result === 'copied' ? what : null);
    const thing = what === 'token' ? 'token' : 'compose file';
    setCopyHint(
      result === 'copied'
        ? null
        : result === 'selected'
          ? `Selected. Press ${copyShortcut()} to copy.`
          : `Select the ${thing} and press ${copyShortcut()} to copy.`,
    );
  }

  return (
    <section className="reveal worker-reveal" aria-labelledby={`${id}-head`}>
      <div className="sr-only" role="status" aria-live="polite">
        {copied ? 'Copied' : ''}
      </div>
      <div className="reveal-head">
        <Icon name="check" size={20} />
        <h3 id={`${id}-head`}>“{added.worker.name}” added</h3>
        <span className="reveal-warn">Copy the token now. It won't be shown again.</span>
      </div>
      <div className="reveal-row">
        <code ref={tokenRef} className="reveal-token">
          {added.token}
        </code>
        <button type="button" className="btn btn-ink btn-lg" onClick={() => void onCopy('token')}>
          <Icon name="copy" size={16} />
          {copied === 'token' ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn btn-ink-outline btn-lg" onClick={onDone}>
          I've saved it
        </button>
      </div>
      <p className="reveal-hint" role="status">
        {copyHint}
      </p>
      <div className="worker-compose">
        <div className="worker-compose-head">
          <span className="reveal-meta">compose.yaml on the worker</span>
          <button
            type="button"
            className="btn btn-ink-outline btn-sm"
            onClick={() => void onCopy('compose')}
          >
            <Icon name="copy" size={14} />
            {copied === 'compose' ? 'Copied' : 'Copy'}
          </button>
        </div>
        <pre ref={composeRef} className="worker-compose-file">
          {compose}
        </pre>
      </div>
      <PlainHttpWarning />
    </section>
  );
}
