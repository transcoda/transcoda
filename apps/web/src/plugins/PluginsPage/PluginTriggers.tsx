import type { PluginDetail } from '@transcoda/contract';
import { useId, useRef } from 'react';
import { Link } from 'wouter';
import { api } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { useToast } from '../../components/Toast.tsx';
import { useAsync } from '../../hooks/use-async.ts';
import { copyShortcut, copyText } from '../../lib/clipboard.ts';
import { triggerAuthText, triggerUrl } from './trigger-text.ts';

type Trigger = PluginDetail['triggers'][number];

/**
 * The webhooks a plugin adds (Sonarr's import trigger, say), in its open settings: the URL to
 * paste into the other app with Copy, how it sends the token, and the token and host it needs.
 * Reads the plugin's detail when the settings open; shows nothing while loading, on a failed load
 * (the rest of the panel still works) or for a plugin without triggers.
 */
export function PluginTriggers({ name }: { name: string }) {
  const { data } = useAsync(() => api.plugins.get({ name }), [name]);
  const id = useId();
  const triggers = data?.triggers ?? [];
  if (triggers.length === 0) return null;
  return (
    <section className="plugin-triggers" aria-labelledby={`${id}-triggers`}>
      <h4 id={`${id}-triggers`}>Triggers</h4>
      <p className="plugin-triggers-intro">
        Webhooks another app calls when it has new files, so Transcoda queues them at once instead
        of at the next library check.
      </p>
      <ul>
        {triggers.map((t) => (
          <TriggerItem key={t.id} trigger={t} />
        ))}
      </ul>
    </section>
  );
}

function TriggerItem({ trigger }: { trigger: Trigger }) {
  const toast = useToast();
  const id = useId();
  const urlRef = useRef<HTMLElement>(null);
  const { url, fromPage } = triggerUrl(trigger, window.location.origin);
  const auth = triggerAuthText(trigger);

  async function copy() {
    // On plain http there may be no way to write the clipboard: then the URL is selected.
    const result = await copyText(url, urlRef.current);
    if (result === 'copied') toast.success('Copied');
    else if (result === 'selected') toast.info(`Selected. Press ${copyShortcut()} to copy.`);
    else toast.error("Couldn't copy the URL");
  }

  return (
    <li className="plugin-trigger">
      <div className="plugin-trigger-head">
        <Icon name="webhook" size={16} />
        <span className="plugin-trigger-title">{trigger.title}</span>
      </div>
      {trigger.description ? (
        <p className="plugin-trigger-description">{trigger.description}</p>
      ) : null}
      <div className="plugin-trigger-url-row">
        <code ref={urlRef} id={`${id}-url`} className="plugin-trigger-url">
          {url}
        </code>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-label={`Copy URL of ${trigger.title}`}
          aria-describedby={`${id}-url`}
          onClick={() => void copy()}
        >
          <Icon name="copy" size={14} />
          Copy URL
        </button>
      </div>
      {fromPage ? (
        <p className="plugin-trigger-note">
          Built from the address of this page, as <span className="mono">TRANSCODA_PUBLIC_URL</span>{' '}
          is not set. Use the host and port the other app reaches Transcoda by.
        </p>
      ) : null}
      {auth === null ? (
        <div className="alert alert-warning" role="alert">
          <Icon name="alert" size={16} round />
          <span>This version of Transcoda can't check this trigger's token, so it never runs.</span>
        </div>
      ) : (
        <dl className="plugin-facts">
          <div>
            <dt>Method</dt>
            <dd className="mono">POST</dd>
          </div>
          <div>
            <dt>Auth</dt>
            <dd>{auth}</dd>
          </div>
          <div>
            <dt>Token</dt>
            <dd>
              An API token with the <span className="mono">jobs:create</span> scope, from{' '}
              <Link href="/settings/api-tokens">Settings → API tokens</Link>
            </dd>
          </div>
          <div>
            <dt>Host</dt>
            <dd>
              The URL's host must be in <span className="mono">TRANSCODA_ALLOWED_HOSTS</span>,
              otherwise the call is refused
            </dd>
          </div>
        </dl>
      )}
    </li>
  );
}
