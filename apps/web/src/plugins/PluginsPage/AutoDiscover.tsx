import { ORPCError } from '@orpc/client';
import type { PluginDiscoverOutput } from '@transcoda/contract';
import { useEffect, useId, useRef, useState } from 'react';
import { api, safe } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { Icon } from '../../components/Icon.tsx';
import { Loading } from '../../components/Loading.tsx';
import {
  filledText,
  foundLabel,
  noneFoundText,
  rateLimitedText,
  STOPPED_EARLY,
  viaWord,
} from './discovery-text.ts';

type Found = PluginDiscoverOutput['found'][number];

type State =
  | { at: 'idle' }
  | { at: 'searching'; network: boolean }
  | { at: 'failed'; message: string }
  | { at: 'result'; result: PluginDiscoverOutput; network: boolean }
  | { at: 'filled'; found: Found; needsKey: boolean };

function retryAfter(err: unknown): number | null {
  if (!(err instanceof ORPCError) || typeof err.data !== 'object' || err.data === null) return null;
  const s = (err.data as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof s === 'number' ? s : null;
}

/**
 * Auto-discover under an integration's URL field: Transcoda searches for the service (Docker
 * names, the gateway, a Jellyfin broadcast; the local network only on a second press) and fills
 * the field with a find. It never saves: the form becomes dirty, and Save and test saves as usual.
 */
export function AutoDiscover({
  name,
  title,
  value,
  needsKey,
  onFill,
}: {
  name: string;
  title: string;
  /** The URL field's value now: a filled field is never overwritten without the list. */
  value: string;
  /** No API key is stored or typed yet: the next step is to enter one. */
  needsKey: boolean;
  /** Puts the url in the field and moves focus on; `found` says what answered there. */
  onFill(url: string, found: Found): void;
}) {
  const [state, setState] = useState<State>({ at: 'idle' });
  const [picked, setPicked] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const listId = useId();

  // A search still running when the form goes away is canceled.
  useEffect(() => () => abort.current?.abort(), []);

  function fill(found: Found) {
    onFill(found.url, found);
    setState({ at: 'filled', found, needsKey });
  }

  async function search(network: boolean) {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setState({ at: 'searching', network });
    const [err, result] = await safe(
      api.plugins.discover({ name, network }, { signal: controller.signal }),
    );
    if (controller.signal.aborted) return;
    abort.current = null;
    if (err || !result) {
      const { code, message } = describeError(err);
      setState({
        at: 'failed',
        message: code === 'RATE_LIMITED' ? rateLimitedText(retryAfter(err)) : message,
      });
      return;
    }
    const [only] = result.found;
    if (only && result.found.length === 1 && value.trim() === '') {
      fill(only);
      return;
    }
    setPicked(result.found[0]?.url ?? null);
    setState({ at: 'result', result, network });
  }

  function cancel() {
    abort.current?.abort();
    abort.current = null;
    setState({ at: 'idle' });
  }

  const searchButton = (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      aria-label={`Auto-discover ${title}`}
      onClick={() => void search(false)}
    >
      <Icon name="search" size={16} />
      Auto-discover
    </button>
  );
  const networkButton = (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void search(true)}>
      Search the local network too
    </button>
  );

  if (state.at === 'searching') {
    return (
      <div className="plugin-discover">
        <div className="plugin-discover-row">
          <Loading
            inline
            label={
              state.network ? `Searching the local network for ${title}…` : `Looking for ${title}…`
            }
          />
          <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (state.at === 'filled') {
    return (
      <div className="plugin-discover">
        <p className="plugin-discover-filled" role="status">
          <Icon name="check" size={16} round />
          <span>{filledText(state.found, state.needsKey)}</span>
        </p>
        <div className="plugin-discover-row">{searchButton}</div>
      </div>
    );
  }

  if (state.at === 'result' && state.result.found.length > 0) {
    const { result } = state;
    const choice = result.found.find((f) => f.url === picked) ?? null;
    return (
      <div className="plugin-discover">
        <fieldset className="plugin-discover-list" aria-describedby={`${listId}-hint`}>
          <legend className="plugin-discover-count">{`Found ${result.found.length}`}</legend>
          <p id={`${listId}-hint`} className="sr-only">
            Pick the one to put in the URL field.
          </p>
          {result.found.map((f) => (
            <label key={f.url} className="plugin-discover-option">
              <input
                type="radio"
                name={`${listId}-found`}
                value={f.url}
                checked={picked === f.url}
                onChange={() => setPicked(f.url)}
              />
              <span className="plugin-discover-what">
                <span className="plugin-discover-product">
                  {f.product}
                  {f.version ? (
                    <span className="mono plugin-discover-version">{f.version}</span>
                  ) : null}
                  {f.name ? <span className="plugin-discover-name">{f.name}</span> : null}
                </span>
                <span className="mono plugin-discover-url">{f.url}</span>
              </span>
              <span className="plugin-discover-via">{viaWord(f.via, result.looked)}</span>
            </label>
          ))}
        </fieldset>
        {result.stoppedEarly ? <p className="field-hint">{STOPPED_EARLY}</p> : null}
        <div className="plugin-discover-row">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={choice === null}
            aria-label={
              choice ? `Use this address: ${foundLabel(choice)} at ${choice.url}` : undefined
            }
            onClick={() => (choice ? fill(choice) : undefined)}
          >
            Use this address
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>
            Cancel
          </button>
          {state.network ? null : networkButton}
        </div>
      </div>
    );
  }

  return (
    <div className="plugin-discover">
      {state.at === 'result' ? (
        <div className="plugin-discover-none" role="status">
          {noneFoundText(title, state.result.looked, state.result.stoppedEarly).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      {state.at === 'failed' ? (
        <div className="alert alert-danger" role="alert">
          <Icon name="cross" round />
          <span>{state.message}</span>
        </div>
      ) : null}
      <div className="plugin-discover-row">
        {searchButton}
        {state.at === 'result' && !state.network ? networkButton : null}
      </div>
    </div>
  );
}
