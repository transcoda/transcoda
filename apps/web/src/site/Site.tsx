import { useEffect, useRef, useState } from 'react';
import { LiveRun } from './LiveRun.tsx';

const REPO = 'https://github.com/transcoda/transcoda';
const BLOB = `${REPO}/blob/main`;
/** A file in the repository, on main. */
const doc = (path: string) => `${BLOB}/${path}`;

export const COMPOSE = `services:
  transcoda:
    image: ghcr.io/transcoda/transcoda:latest
    ports: ["8080:8080"]
    volumes:
      - ./config:/config
      - /mnt/ssd/transcode:/transcode
      - /mnt/media:/media`;

/** The repository's docs, linked, never copied onto the site. */
const DOCS: [string, string][] = [
  ['Example workflows', 'examples/workflows/README.md'],
  ['Environment variables', 'docs/env.md'],
  ['Encode video', 'docs/encode-video.md'],
  ['Likely savings', 'docs/likely-savings.md'],
  ['Plugins', 'docs/plugins.md'],
  ['MCP server', 'docs/mcp.md'],
  ['Metrics', 'docs/metrics.md'],
  ['How it compares', 'docs/comparison.md'],
];

/** Copies the compose file; where the clipboard is refused, selects it for a manual copy. */
function CopyButton({ target }: { target: React.RefObject<HTMLPreElement | null> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  const selectAll = () => {
    const el = target.current;
    const selection = window.getSelection();
    if (!el || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  };
  const copy = () => {
    const text = target.current?.textContent ?? '';
    if (!navigator.clipboard) return selectAll();
    navigator.clipboard.writeText(text).then(() => setCopied(true), selectAll);
  };
  return (
    <button type="button" className="site-copy" onClick={copy}>
      <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

/** transcoda.app: the live run, then how to start, the other examples and the docs. */
export function Site() {
  const compose = useRef<HTMLPreElement>(null);
  return (
    <>
      <a className="skip-link" href="#run">
        Skip to how to run it
      </a>
      <header className="site-header">
        <div className="site-wrap">
          <a className="site-logo" href={REPO}>
            transcoda<span aria-hidden="true">_</span>
          </a>
          <nav className="site-nav" aria-label="Main">
            <a href="#run">run</a>
            <a href={`${REPO}/tree/main/docs`}>docs</a>
            <a href={REPO}>github</a>
          </nav>
        </div>
      </header>
      <main>
        <LiveRun />
        <section className="site-start" id="run" aria-labelledby="run-title">
          <div className="site-wrap">
            <div>
              <h2 id="run-title">Run it</h2>
              <div className="site-code">
                <div className="site-code-bar">
                  <span>docker-compose.yml</span>
                  <CopyButton target={compose} />
                </div>
                <pre ref={compose}>{COMPOSE}</pre>
              </div>
            </div>
            <div>
              <h2>Then</h2>
              <ol className="site-steps">
                <li>
                  <code>docker compose up -d</code>
                </li>
                <li>Open port 8080 and create your account.</li>
                <li>Add a library, open Save space, dry run one file.</li>
              </ol>
              <p className="site-small">
                The full compose file adds PUID/PGID, the plugin user and hardening.{' '}
                <a href={`${REPO}#install`}>Install guide</a> ·{' '}
                <a href={doc('docs/env.md')}>all settings</a>
              </p>
            </div>
          </div>
        </section>
        <section className="site-more" aria-labelledby="more-title">
          <div className="site-wrap">
            <h2 id="more-title">Other examples</h2>
            <ul className="site-rows">
              <li>
                <a href={doc('examples/workflows/README.md')}>Play everywhere</a>
                <span>
                  Re-encode only what your devices can’t play, add a stereo track, extract subtitles
                  to files.
                </span>
              </li>
              <li>
                <a href={doc('examples/workflows/README.md')}>Keep my languages</a>
                <span>
                  Keep the audio and subtitle languages you list, drop duplicates, set the defaults.
                </span>
              </li>
              <li>
                <a href={doc('docs/plugins.md')}>Fit in</a>
                <span>
                  Sonarr, Radarr, Jellyfin, Bazarr, Discord, ntfy. A REST API, an MCP server,
                  Prometheus metrics.
                </span>
              </li>
            </ul>
            <h2 id="docs-title">Docs</h2>
            <ul className="site-docs" aria-labelledby="docs-title">
              {DOCS.map(([label, path]) => (
                <li key={path}>
                  <a href={doc(path)}>{label}</a>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
      <footer className="site-footer">
        <div className="site-wrap">
          <span>GPL-3.0 · ghcr.io/transcoda/transcoda is the only official image</span>
          <a href={doc('SECURITY.md')}>security</a>
        </div>
      </footer>
    </>
  );
}
