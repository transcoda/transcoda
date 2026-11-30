import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXAMPLES } from './examples.ts';
import { buildFrames } from './replay.ts';
import { COMPOSE, Site } from './Site.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The meter's words: "Tidy tracks · running", then the figure and its unit. */
const meter = () => ({
  live: document.querySelector('.site-live')?.textContent,
  figure: document.querySelector('.site-saved')?.textContent,
});

/** How long an example plays, from its first frame to its finished run. */
const runMs = (i: number) => {
  const e = EXAMPLES[i];
  return e ? buildFrames(e.run, e.demos).reduce((sum, f) => sum + f.ms, 0) : 0;
};

/**
 * Moves the replay on by `ms`, in small steps: each frame sets its timer once the one before has
 * rendered.
 */
async function play(ms: number) {
  for (let t = 0; t < ms; t += 50) {
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
  }
}

/** The replay's timers and the count-up's frames, faked. */
const fakeTimers = () =>
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
    ],
  });

const selected = () => screen.getByRole('tab', { selected: true }).textContent;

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

describe('the example tabs', () => {
  it('are a tablist of the four examples, the first selected and the only one in the tab order', async () => {
    await show();
    const tabs = within(screen.getByRole('tablist', { name: 'Examples' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Save space',
      'Tidy tracks',
      'Embed subtitles',
      'Check for damage',
    ]);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
    const panel = screen.getByRole('tabpanel', { name: 'Save space' });
    expect(tabs[0]?.getAttribute('aria-controls')).toBe(panel.id);
    expect(meter()).toEqual({ live: 'Save space · running', figure: '0.0GB saved' });
  });

  it('play one after the other', async () => {
    fakeTimers();
    await show();
    await play(runMs(0) + 100);
    expect(selected()).toBe('Tidy tracks');
    expect(meter()).toEqual({ live: 'Tidy tracks · running', figure: '0tracks removed' });
    expect(screen.getByTestId('tc-node-languages')).toBeTruthy();
  });

  it('a picked example plays from its start and stays finished: no more rotation', async () => {
    fakeTimers();
    await show();
    await play(2000);
    fireEvent.click(screen.getByRole('tab', { name: 'Embed subtitles' }));
    expect(selected()).toBe('Embed subtitles');
    expect(meter().live).toBe('Embed subtitles · running');
    await play(runMs(2) + 5000);
    expect(selected()).toBe('Embed subtitles');
    expect(meter()).toEqual({ live: 'Embed subtitles · finished', figure: '5subtitles embedded' });
  });

  it('move on from the focused tab, even after the rotation moved the selection', async () => {
    fakeTimers();
    await show();
    const first = screen.getByRole('tab', { name: 'Save space' });
    first.focus();
    await play(runMs(0) + 100);
    expect(selected()).toBe('Tidy tracks');
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(selected()).toBe('Tidy tracks');
    expect(document.activeElement?.textContent).toBe('Tidy tracks');
  });

  it('held still (?still), show a picked example finished', async () => {
    window.history.replaceState(null, '', '?still');
    try {
      await show();
      fireEvent.click(screen.getByRole('tab', { name: 'Embed subtitles' }));
      expect(meter()).toEqual({
        live: 'Embed subtitles · finished',
        figure: '5subtitles embedded',
      });
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('move with the arrow keys, Home and End, taking the focus along', async () => {
    await show();
    const first = screen.getByRole('tab', { name: 'Save space' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(selected()).toBe('Check for damage');
    expect(document.activeElement?.textContent).toBe('Check for damage');
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowRight' });
    expect(selected()).toBe('Save space');
    fireEvent.keyDown(document.activeElement as Element, { key: 'End' });
    expect(selected()).toBe('Check for damage');
    fireEvent.keyDown(document.activeElement as Element, { key: 'Home' });
    expect(selected()).toBe('Save space');
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('with reduced motion, show each example finished, and nothing moves on', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    fakeTimers();
    await show();
    expect(meter()).toEqual({ live: 'Save space · finished', figure: '12.5GB saved' });
    await play(runMs(0) + 1000);
    expect(selected()).toBe('Save space');
    fireEvent.click(screen.getByRole('tab', { name: 'Tidy tracks' }));
    expect(meter()).toEqual({ live: 'Tidy tracks · finished', figure: '10tracks removed' });
    const log = document.querySelector('.site-log')?.textContent;
    await play(5000);
    expect(document.querySelector('.site-log')?.textContent).toBe(log);
  });
});
