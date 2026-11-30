import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMPOSE, Site } from './Site.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function show() {
  const result = render(<Site />);
  await act(async () => {});
  return result;
}

describe('Site', () => {
  it('opens on the headline, with Save space drawn by the job page canvas', async () => {
    await show();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Run ffmpeg on your whole library.',
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    // The first frame: nothing has run yet, every step is waiting.
    expect(screen.getByTestId('tc-node-render')).toBeTruthy();
    expect(screen.getByTestId('tc-node-gate')).toBeTruthy();
  });

  it('heads the page with the app’s mark and wordmark, linked to the repository', async () => {
    await show();
    const banner = screen.getByRole('banner');
    const logo = within(banner).getByRole('link', { name: 'transcoda' });
    expect(logo.getAttribute('href')).toBe('https://github.com/transcoda/transcoda');
    expect(logo.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  });

  it('copies the compose file and says so', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await show();
    const run = screen.getByRole('region', { name: 'Run it' });
    await act(async () => {
      fireEvent.click(within(run).getByRole('button', { name: 'Copy' }));
    });
    expect(writeText).toHaveBeenCalledWith(COMPOSE);
    expect(within(run).getByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('links into the repository docs rather than copying them', async () => {
    await show();
    const docs = screen.getByRole('list', { name: 'Docs' });
    for (const link of within(docs).getAllByRole('link')) {
      expect(link.getAttribute('href')).toMatch(
        /^https:\/\/github\.com\/transcoda\/transcoda\/blob\/main\//,
      );
    }
  });
});
