import { Component, type ReactNode, useId } from 'react';
import { reportRenderError } from '../lib/client-errors/client-errors.ts';
import { useOverrideTitle } from '../lib/page-title.ts';
import { Icon } from './Icon.tsx';

/** What a page shows instead of itself when it failed to draw: what happened, and Reload. */
function PageError({ reload }: { reload: () => void }) {
  const titleId = useId();
  useOverrideTitle('Page error');
  return (
    <div className="page page-error">
      <section className="page-error-state" role="alert" aria-labelledby={titleId}>
        <span className="page-error-icon" aria-hidden="true">
          <Icon name="alert" size={24} />
        </span>
        <h1 id={titleId} className="page-error-title">
          This page hit an error
        </h1>
        <p>Reload to try again. If it keeps happening, the server's log has the details.</p>
        <button type="button" className="btn btn-primary" onClick={reload}>
          <Icon name="refresh" size={16} />
          Reload
        </button>
      </section>
    </div>
  );
}

/**
 * Catches an error a page throws while React draws it, so the app frame and its navigation stay
 * and the page shows `PageError` instead of the tab going blank. The error is reported once, as a
 * `render` error (docs/dev/web-ui.md, "Error reports"). Going to another address (`resetKey`, the
 * location) draws the page again.
 */
export class PageErrorBoundary extends Component<
  {
    resetKey: string;
    children: ReactNode;
    /** Reloads the browser page (a test passes its own). */
    reload?: () => void;
  },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    reportRenderError(error);
  }

  override componentDidUpdate(prev: { resetKey: string }, prevState: { failed: boolean }): void {
    // Only once the message is up: a page that throws right after a navigation keeps it.
    if (prevState.failed && this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return <PageError reload={this.props.reload ?? (() => window.location.reload())} />;
  }
}
