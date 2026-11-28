import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { clientErrors } from '../lib/client-errors/client-errors.ts';
import { PageErrorBoundary } from './PageErrorBoundary.tsx';

function Broken({ error }: { error: Error }): never {
  throw error;
}

let capture: MockInstance<typeof clientErrors.capture>;
beforeEach(() => {
  capture = vi.spyOn(clientErrors, 'capture').mockImplementation(() => undefined);
  // React logs the error it caught; the test does not need it in the output.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PageErrorBoundary', () => {
  it('shows the page while it draws', () => {
    render(<PageErrorBoundary resetKey="/jobs">fine</PageErrorBoundary>);
    expect(screen.getByText('fine')).toBeTruthy();
    expect(capture).not.toHaveBeenCalled();
  });

  it('shows a message with Reload instead of a page that throws, and reports it once', () => {
    const error = new Error('cannot read the jobs');
    render(
      <PageErrorBoundary resetKey="/jobs">
        <Broken error={error} />
      </PageErrorBoundary>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('This page hit an error');
    expect(screen.getByRole('heading', { level: 1, name: 'This page hit an error' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(document.title).toContain('Page error');
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'render', name: 'Error', message: 'cannot read the jobs' }),
    );
  });

  it('Reload reloads the browser page', () => {
    const reload = vi.fn();
    render(
      <PageErrorBoundary resetKey="/jobs" reload={reload}>
        <Broken error={new Error('x')} />
      </PageErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('draws the page again at another address', () => {
    const view = render(
      <PageErrorBoundary resetKey="/jobs">
        <Broken error={new Error('x')} />
      </PageErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    view.rerender(<PageErrorBoundary resetKey="/jobs">fine</PageErrorBoundary>);
    // Same address: the message stays until the person reloads or goes elsewhere.
    expect(screen.queryByText('fine')).toBeNull();
    view.rerender(<PageErrorBoundary resetKey="/libraries">fine</PageErrorBoundary>);
    expect(screen.getByText('fine')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the message when the page throws right after going to another address', () => {
    const view = render(<PageErrorBoundary resetKey="/jobs">fine</PageErrorBoundary>);
    view.rerender(
      <PageErrorBoundary resetKey="/libraries">
        <Broken error={new Error('x')} />
      </PageErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(capture).toHaveBeenCalledTimes(1);
  });
});
