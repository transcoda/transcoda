import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const OFF = { on: false, refused: [] };

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'wouter';

const logout = vi.fn();
const appearance = vi.hoisted(() => ({
  current: { theme: 'system', serverName: null } as { theme: string; serverName: string | null },
}));
/** What the signed-in role may do; null: everything. */
const allowed = vi.hoisted(() => ({ current: null as string[] | null }));
const jobsList = vi.hoisted(() => vi.fn());
const pluginsList = vi.hoisted(() => vi.fn());
const appUpdate = vi.hoisted(() => vi.fn());
const events = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock('../api/client.ts', () => ({
  api: {
    system: {
      health: vi.fn().mockResolvedValue({ status: 'ok', version: '1.2.3' }),
      update: appUpdate,
    },
    jobs: { list: jobsList, get: vi.fn() },
    plugins: { list: pluginsList },
    events,
    queue: {
      status: vi.fn().mockResolvedValue({
        paused: false,
        lanes: { encode: null, quick: null },
        preparing: [],
      }),
    },
  },
}));
vi.mock('../auth/use-auth.ts', () => ({
  useAuth: () => ({
    user: { username: 'admin' },
    logout,
    appearance: appearance.current,
    can: (p: string) => allowed.current === null || allowed.current.includes(p),
  }),
}));

import { resetAppUpdate } from '../hooks/use-app-update.ts';
import { EventsProvider } from '../hooks/use-events.ts';
import { clientErrors } from '../lib/client-errors/client-errors.ts';
import { setBeforeNavigate } from '../lib/navigation.tsx';
import { resetPluginsNav } from '../plugins/use-plugins-nav.ts';
import { fakeEventSource } from '../testing/fake-event-stream.ts';
import { counts, fx } from '../testing/fixtures/jobs.ts';
import { plugin } from '../testing/fixtures/plugins.ts';
import { renderAt } from '../testing/render.tsx';
import { Shell } from './Shell.tsx';

/** A page that fails to draw at /jobs and draws everywhere else. */
function FailsOnJobs() {
  const [location] = useLocation();
  if (location === '/jobs') throw new Error('cannot draw the jobs');
  return <p>drawn</p>;
}

const NO_UPDATE = { current: '1.2.3', checking: true, checkedAt: null, update: null };
const withAppUpdate = (version: string | null) =>
  appUpdate.mockResolvedValue({
    ...NO_UPDATE,
    update:
      version === null
        ? null
        : {
            version,
            url: 'https://x/r',
            changelogUrl: 'https://x/c',
            releases: [],
            olderReleases: 0,
          },
  });

beforeEach(() => {
  resetPluginsNav();
  resetAppUpdate();
  appUpdate.mockReset().mockResolvedValue(NO_UPDATE);
  pluginsList.mockReset().mockResolvedValue({ plugins: [], missing: [], development: OFF });
  jobsList.mockReset().mockResolvedValue({ jobs: [], counts: counts() });
});
afterEach(() => {
  cleanup();
  logout.mockReset();
  appearance.current = { theme: 'system', serverName: null };
  allowed.current = null;
});

describe('Shell', () => {
  const NOTICE = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';

  it("keeps the scroll offset at the top bar's rendered height when the bar wraps to two rows", () => {
    const root = document.documentElement;
    let barHeight = 129;
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('topbar') ? barHeight : 0;
      });
    const resized: Array<() => void> = [];
    const RealObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {
        resized.push(() => this.callback([], this as unknown as ResizeObserver));
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    try {
      appearance.current = { theme: 'system', serverName: 'A rather long server name here' };
      const view = render(<Shell>x</Shell>);
      expect(root.style.getPropertyValue('--topbar-h')).toBe('129px');
      // Back on one row: the offset follows.
      barHeight = 69;
      act(() => {
        for (const fire of resized) fire();
      });
      expect(root.style.getPropertyValue('--topbar-h')).toBe('69px');
      view.unmount();
      expect(root.style.getPropertyValue('--topbar-h')).toBe('');
      // The editor's rail has no top bar, so the token stands.
      render(<Shell rail>x</Shell>);
      expect(root.style.getPropertyValue('--topbar-h')).toBe('');
    } finally {
      globalThis.ResizeObserver = RealObserver;
      height.mockRestore();
    }
  });

  it('shows the TMDB notice when the tmdb plugin is installed', async () => {
    pluginsList.mockResolvedValue({
      plugins: [plugin(), plugin({ name: 'tmdb' })],
      missing: [],
      development: OFF,
    });
    render(<Shell>x</Shell>);
    expect(await screen.findByText(NOTICE)).toBeTruthy();
  });

  it('shows the plugin developer mode banner on every layout while the mode is on, with no way to close it', async () => {
    pluginsList.mockResolvedValue({
      plugins: [plugin({ development: true })],
      missing: [],
      development: { on: true, refused: [] },
    });
    const view = render(<Shell>x</Shell>);
    const banner = await screen.findByText(/Plugin developer mode is on/);
    expect(banner.closest('[role="status"]')?.querySelector('button')).toBeNull();
    view.unmount();
    render(<Shell rail>x</Shell>);
    expect(await screen.findByText(/Plugin developer mode is on/)).toBeTruthy();
  });

  it('shows no developer mode banner while the mode is off', async () => {
    render(<Shell>x</Shell>);
    await waitFor(() => expect(pluginsList).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Plugin developer mode is on/)).toBeNull();
  });

  it('shows no TMDB notice in the rail (editor) layout', async () => {
    pluginsList.mockResolvedValue({
      plugins: [plugin({ name: 'tmdb' })],
      missing: [],
      development: OFF,
    });
    render(<Shell rail>x</Shell>);
    await waitFor(() => expect(pluginsList).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('asks for the plugin list once across Shells', async () => {
    const first = render(<Shell>x</Shell>);
    await screen.findByText('admin');
    await waitFor(() => expect(pluginsList).toHaveBeenCalledTimes(1));
    first.unmount();
    render(<Shell>x</Shell>);
    await screen.findByText('admin');
    expect(pluginsList).toHaveBeenCalledTimes(1);
  });

  it('shows no TMDB notice without the tmdb plugin, or when the list cannot be read', async () => {
    const view = render(<Shell>x</Shell>);
    await screen.findByText('admin');
    expect(pluginsList).toHaveBeenCalled();
    expect(screen.queryByText(NOTICE)).toBeNull();
    view.unmount();
    pluginsList.mockRejectedValue(new Error('down'));
    render(<Shell>x</Shell>);
    await screen.findByText('admin');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('shows username and nav, and no version (it lives in About and on the login page)', async () => {
    render(
      <Shell>
        <p>content</p>
      </Shell>,
    );
    expect(await screen.findByText('admin')).toBeTruthy();
    expect(screen.queryByText('v1.2.3')).toBeNull();
    expect(screen.getByText('admin')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Workflows' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByText('content')).toBeTruthy();
  });

  it('has one Settings item (API tokens live inside it); Jobs is a link', () => {
    render(<Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByText('API tokens')).toBeNull();
    expect(nav.textContent).not.toContain('later');
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe(
      '/settings',
    );
    expect(within(nav).getByRole('link', { name: 'Jobs' }).getAttribute('href')).toBe('/jobs');
  });

  it('has a Recycle folder item after Libraries', () => {
    render(<Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const names = within(nav)
      .getAllByRole('link')
      .map((l) => l.textContent?.trim());
    expect(names.indexOf('Recycle folder')).toBe(names.indexOf('Libraries') + 1);
    expect(within(nav).getByRole('link', { name: 'Recycle folder' }).getAttribute('href')).toBe(
      '/recycle',
    );
  });

  it('leaves out Recycle folder and Plugins for a role that cannot manage them', () => {
    allowed.current = ['read', 'metrics'];
    render(<Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const names = within(nav)
      .getAllByRole('link')
      .map((l) => l.textContent?.trim());
    expect(names).toEqual(expect.arrayContaining(['Workflows', 'Jobs', 'Libraries', 'Settings']));
    expect(names).not.toContain('Recycle folder');
    expect(names).not.toContain('Plugins');
  });

  it('starts with a skip link to the main content, in both layouts', () => {
    for (const rail of [false, true]) {
      const { container } = render(<Shell rail={rail}>x</Shell>);
      const skip = container.querySelector('a.skip-link') as HTMLAnchorElement;
      expect(skip.textContent).toBe('Skip to content');
      expect(skip.getAttribute('href')).toBe('#main-content');
      const main = container.querySelector('main') as HTMLElement;
      expect(main.id).toBe('main-content');
      expect(main.getAttribute('tabindex')).toBe('-1');
      // It is the first thing a keyboard reaches.
      expect(container.querySelector('.shell')?.firstElementChild).toBe(skip);
      cleanup();
    }
  });

  it('Plugins is a link now, not a coming-in-M3 item', () => {
    render(<Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Plugins' }).getAttribute('href')).toBe(
      '/plugins',
    );
    expect(nav.textContent).not.toContain('coming in M3');
  });

  describe('plugin updates badge', () => {
    const withUpdates = (n: number) =>
      pluginsList.mockResolvedValue({
        plugins: [
          plugin({ name: 'quiet' }),
          ...Array.from({ length: n }, (_, i) =>
            plugin({ name: `p${i}`, updateAvailable: '2.0.0' }),
          ),
        ],
        missing: [],
        development: OFF,
      });

    it('counts the installed plugins with an update, and the link opens the Updates tab', async () => {
      withUpdates(2);
      render(<Shell>x</Shell>);
      const nav = screen.getByRole('navigation', { name: 'Main' });
      const link = await within(nav).findByRole('link', {
        name: 'Plugins, 2 updates available',
      });
      expect(link.querySelector('.nav-count')?.textContent).toBe('2');
      expect(link.getAttribute('href')).toBe('/plugins?show=updates');
    });

    it('says "1 update available" for one', async () => {
      withUpdates(1);
      render(<Shell>x</Shell>);
      expect(await screen.findByRole('link', { name: 'Plugins, 1 update available' })).toBeTruthy();
    });

    it('is hidden at 0, and the link stays plain /plugins', async () => {
      withUpdates(0);
      render(<Shell>x</Shell>);
      await waitFor(() => expect(pluginsList).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      const link = screen.getByRole('link', { name: 'Plugins' });
      expect(link.querySelector('.nav-count')).toBeNull();
      expect(link.getAttribute('href')).toBe('/plugins');
    });

    it('stays lit on the Plugins page whichever link led there', async () => {
      withUpdates(2);
      renderAt('/plugins', <Shell>x</Shell>);
      const link = await screen.findByRole('link', { name: 'Plugins, 2 updates available' });
      expect(link.getAttribute('aria-current')).toBe('page');
    });

    it('updates live when plugins.changed arrives', async () => {
      const fake = fakeEventSource();
      events.subscribe.mockReset().mockImplementation(fake.subscribe);
      withUpdates(0);
      render(
        <EventsProvider>
          <Shell>x</Shell>
        </EventsProvider>,
      );
      await waitFor(() => expect(fake.streams).toHaveLength(1));
      withUpdates(3);
      await act(async () =>
        fake
          .last()
          .push({ type: 'plugins.changed', name: 'p0', state: 'running', stateReason: null }),
      );
      expect(
        await screen.findByRole(
          'link',
          { name: 'Plugins, 3 updates available' },
          { timeout: 3000 },
        ),
      ).toBeTruthy();
    });
  });

  describe('Transcoda update badge', () => {
    it('a newer release: a 1 on Settings, and the link opens About', async () => {
      withAppUpdate('1.3.0');
      render(<Shell>x</Shell>);
      const nav = screen.getByRole('navigation', { name: 'Main' });
      const link = await within(nav).findByRole('link', {
        name: 'Settings, 1 Transcoda update available',
      });
      expect(link.querySelector('.nav-count')?.textContent).toBe('1');
      expect(link.getAttribute('href')).toBe('/settings/about');
    });

    it('no newer release (or no answer): no badge, the link opens Settings', async () => {
      render(<Shell>x</Shell>);
      const nav = screen.getByRole('navigation', { name: 'Main' });
      await waitFor(() => expect(appUpdate).toHaveBeenCalled());
      const link = within(nav).getByRole('link', { name: 'Settings' });
      expect(link.getAttribute('href')).toBe('/settings');
      expect(link.querySelector('.nav-count')).toBeNull();
    });

    it('appears live when app.update arrives', async () => {
      const fake = fakeEventSource();
      events.subscribe.mockReset().mockImplementation(fake.subscribe);
      render(
        <EventsProvider>
          <Shell>x</Shell>
        </EventsProvider>,
      );
      await waitFor(() => expect(fake.streams).toHaveLength(1));
      withAppUpdate('1.3.0');
      await act(async () => fake.last().push({ type: 'app.update', version: '1.3.0' }));
      expect(
        await screen.findByRole(
          'link',
          { name: 'Settings, 1 Transcoda update available' },
          { timeout: 3000 },
        ),
      ).toBeTruthy();
    });
  });

  it('Shell shows the running count on the Jobs nav item', async () => {
    jobsList.mockResolvedValue({
      jobs: [],
      counts: counts({ encoding: 1, verifying: 1, queued: 37, failed: 4 }),
    });
    render(<Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const jobs = await within(nav).findByRole('link', { name: 'Jobs, 2 running' });
    expect(jobs.querySelector('.nav-count')?.textContent).toBe('2');
    expect(jobsList).toHaveBeenCalledWith({ limit: 1 });
  });

  it('Shell leaves a job waiting for approval out of the Jobs running count', async () => {
    jobsList.mockResolvedValue({
      jobs: [],
      counts: counts({ encoding: 1, verifying: 2 }),
      awaitingApprovalCount: 1,
    });
    render(<Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const jobs = await within(nav).findByRole('link', { name: 'Jobs, 2 running' });
    expect(jobs.querySelector('.nav-count')?.textContent).toBe('2');
  });

  it('Shell shows no Jobs count when the only active job waits for approval', async () => {
    jobsList.mockResolvedValue({
      jobs: [],
      counts: counts({ verifying: 1 }),
      awaitingApprovalCount: 1,
    });
    render(<Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(jobsList).toHaveBeenCalled());
    await act(async () => {});
    const jobs = within(nav).getByRole('link', { name: 'Jobs' });
    expect(jobs.querySelector('.nav-count')).toBeNull();
  });

  describe('activity widget (#9)', () => {
    const busy = () =>
      jobsList.mockResolvedValue({
        jobs: [fx.running],
        counts: counts({ encoding: 1, queued: 3 }),
      });

    it('sits in the top bar left of the user while a job runs', async () => {
      busy();
      const { container } = render(<Shell>x</Shell>);
      const button = await screen.findByRole('button', { name: /^Activity: encoding 1 job/ });
      const end = container.querySelector('.topbar-end') as HTMLElement;
      const activity = button.closest('.activity') as HTMLElement;
      expect(activity.parentElement).toBe(end);
      expect(activity.nextElementSibling).toBe(end.querySelector('.user'));
    });

    it('is absent when nothing runs or waits', async () => {
      render(<Shell>x</Shell>);
      await screen.findByText('admin');
      // The widget's own list (the running states) has answered.
      await waitFor(() =>
        expect(jobsList.mock.calls.some(([input]) => input && 'state' in input)).toBe(true),
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByRole('button', { name: /^Activity/ })).toBeNull();
    });

    it('is absent in the rail (the editor has no top bar)', async () => {
      busy();
      render(<Shell rail>x</Shell>);
      await waitFor(() => expect(jobsList).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByRole('button', { name: /^Activity/ })).toBeNull();
    });
  });

  it('Shell links Libraries', () => {
    renderAt('/libraries', <Shell>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const link = within(nav).getByRole('link', { name: 'Libraries' });
    expect(link.getAttribute('href')).toBe('/libraries');
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(within(nav).queryByText('M3.5')).toBeNull();
  });

  it('shows an error when logout fails, without an unhandled rejection', async () => {
    logout.mockRejectedValue(new Error('boom'));
    render(<Shell>x</Shell>);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't sign out/i);
  });

  it('calls logout', async () => {
    logout.mockResolvedValue(undefined);
    render(<Shell>x</Shell>);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
  });

  it('rail mode (the editor): no top bar, icon nav with names and tooltips, home and sign out', async () => {
    logout.mockResolvedValue(undefined);
    const { container } = render(<Shell rail>x</Shell>);
    expect(container.querySelector('.topbar')).toBeNull();
    expect(screen.queryByText('v1.2.3')).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const workflows = within(nav).getByRole('link', { name: 'Workflows' });
    expect(workflows.getAttribute('title')).toBe('Workflows');
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('title')).toBe(
      'Settings',
    );
    expect(within(nav).getByRole('link', { name: 'Transcoda home' }).getAttribute('href')).toBe(
      '/',
    );
    expect(within(nav).getByRole('link', { name: 'Jobs' }).getAttribute('title')).toBe('Jobs');
    fireEvent.click(within(nav).getByRole('button', { name: 'Sign out admin' }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
  });

  it('Settings is the current nav item on every settings section', () => {
    for (const path of ['/settings', '/settings/about', '/settings/api-tokens']) {
      renderAt(path, <Shell>x</Shell>);
      const nav = screen.getByRole('navigation', { name: 'Main' });
      expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe(
        'page',
      );
      cleanup();
    }
  });

  it('shows the server name after the brand when one is set', async () => {
    appearance.current = { theme: 'system', serverName: 'Basement' };
    const { container } = render(<Shell>x</Shell>);
    await screen.findByText('admin');
    const name = container.querySelector('.topbar .server-name') as HTMLElement;
    expect(name.textContent).toBe('Basement');
    expect(container.querySelector('.topbar .brand')?.nextElementSibling).toBe(name);
  });

  it('shows no server name when none is set', async () => {
    const { container } = render(<Shell>x</Shell>);
    await screen.findByText('admin');
    expect(container.querySelector('.server-name')).toBeNull();
  });

  it('Workflows stays the current nav item inside a workflow', () => {
    renderAt('/workflows/abc', <Shell rail>x</Shell>);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Workflows' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe(
      null,
    );
  });

  it('every nav link, the rail mark and the brand go through the leave guard', () => {
    const asked: string[] = [];
    const release = setBeforeNavigate((target) => {
      asked.push('to' in target ? target.to : 'run');
      return false;
    });
    try {
      for (const rail of [true, false]) {
        const view = renderAt('/workflows/abc', <Shell rail={rail}>x</Shell>);
        const nav = screen.getByRole('navigation', { name: 'Main' });
        fireEvent.click(within(nav).getByRole('link', { name: 'Workflows' }));
        fireEvent.click(within(nav).getByRole('link', { name: 'Settings' }));
        fireEvent.click(
          rail
            ? within(nav).getByRole('link', { name: 'Transcoda home' })
            : (view.container.querySelector('.brand') as HTMLElement),
        );
        expect(view.location()).toBe('/workflows/abc');
        cleanup();
      }
    } finally {
      release();
    }
    expect(asked).toEqual(['/', '/settings', '/', '/', '/settings', '/']);
  });

  it('Sign out (top bar and rail) asks the leave guard first; a held log out runs only when let go', async () => {
    logout.mockResolvedValue(undefined);
    const held: Array<() => void> = [];
    const release = setBeforeNavigate((target) => {
      if ('run' in target) held.push(target.run);
      return false;
    });
    try {
      for (const rail of [false, true]) {
        render(<Shell rail={rail}>x</Shell>);
        fireEvent.click(screen.getByRole('button', { name: rail ? 'Sign out admin' : 'Sign out' }));
        cleanup();
      }
      await Promise.resolve();
      expect(logout).not.toHaveBeenCalled();
      expect(held).toHaveLength(2);
      held[0]?.();
      await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    } finally {
      release();
    }
  });

  describe('phone (below 640 px): one shell header with a drawer on every page', () => {
    const realMatchMedia = window.matchMedia;
    beforeEach(() => {
      window.matchMedia = (query: string) =>
        ({
          matches: query === '(max-width: 639px)',
          media: query,
          onchange: null,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
          dispatchEvent: () => false,
        }) as MediaQueryList;
    });
    afterEach(() => {
      window.matchMedia = realMatchMedia;
    });

    it('shows the brand and a Menu button that opens and closes the navigation drawer', () => {
      const { container } = render(<Shell>x</Shell>);
      const header = container.querySelector('header.topbar') as HTMLElement;
      expect(within(header).getByRole('link', { name: /transcoda/i })).toBeTruthy();
      const menu = within(header).getByRole('button', { name: 'Menu' });
      expect(menu.getAttribute('aria-controls')).toBe('main-nav');
      expect(menu.getAttribute('aria-expanded')).toBe('false');
      const nav = screen.getByRole('navigation', { name: 'Main' });
      expect(nav.getAttribute('data-open')).toBeNull();
      fireEvent.click(menu);
      expect(menu.getAttribute('aria-expanded')).toBe('true');
      expect(nav.getAttribute('data-open')).toBe('true');
      fireEvent.click(menu);
      expect(menu.getAttribute('aria-expanded')).toBe('false');
    });

    it('the editor (rail) gets the phone header and drawer too, never the icon rail (P1)', () => {
      const { container } = render(<Shell rail>x</Shell>);
      expect(container.querySelector('.shell.is-rail')).toBeNull();
      expect(container.querySelector('.sidenav.rail')).toBeNull();
      const header = container.querySelector('header.topbar') as HTMLElement;
      expect(within(header).getByRole('button', { name: 'Menu' })).toBeTruthy();
    });

    it('closes on Escape (focus back on Menu) and when a destination is chosen', () => {
      renderAt('/jobs', <Shell>x</Shell>);
      const menu = screen.getByRole('button', { name: 'Menu' });
      const nav = screen.getByRole('navigation', { name: 'Main' });
      fireEvent.click(menu);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(menu.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(menu);
      fireEvent.click(menu);
      fireEvent.click(within(nav).getByRole('link', { name: 'Libraries' }));
      expect(menu.getAttribute('aria-expanded')).toBe('false');
    });

    it('puts the activity count before the Menu button', async () => {
      jobsList.mockResolvedValue({
        jobs: [fx.running],
        counts: counts({ encoding: 1, queued: 3 }),
      });
      const { container } = render(<Shell>x</Shell>);
      const button = await screen.findByRole('button', { name: /^Activity: encoding 1 job/ });
      expect(button.querySelector('.activity-count')?.textContent).toBe('4');
      const header = container.querySelector('header.topbar') as HTMLElement;
      expect(button.closest('.activity')?.parentElement).toBe(header);
      expect(button.closest('.activity')?.nextElementSibling).toBe(
        within(header).getByRole('button', { name: 'Menu' }),
      );
    });

    it('leaves the server name out of the phone header', async () => {
      appearance.current = { theme: 'system', serverName: 'Basement' };
      const { container } = render(<Shell>x</Shell>);
      await screen.findByText('admin');
      expect(container.querySelector('.server-name')).toBeNull();
    });

    it('keeps one Sign out, with the user name, inside the drawer', async () => {
      logout.mockResolvedValue(undefined);
      render(<Shell>x</Shell>);
      const nav = screen.getByRole('navigation', { name: 'Main' });
      expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
      expect(within(nav).getByText('admin')).toBeTruthy();
      fireEvent.click(within(nav).getByRole('button', { name: 'Sign out' }));
      await waitFor(() => expect(logout).toHaveBeenCalled());
    });
  });

  describe('a page that fails to draw', () => {
    beforeEach(() => {
      vi.spyOn(clientErrors, 'capture').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    for (const rail of [false, true]) {
      it(`shows a message with Reload and keeps the nav${rail ? ' (rail)' : ''}`, () => {
        const view = renderAt(
          '/jobs',
          <Shell rail={rail}>
            <FailsOnJobs />
          </Shell>,
        );
        const main = screen.getByRole('main');
        expect(within(main).getByRole('heading', { name: 'This page hit an error' })).toBeTruthy();
        expect(within(main).getByRole('button', { name: 'Reload' })).toBeTruthy();
        const nav = screen.getByRole('navigation', { name: 'Main' });
        expect(within(nav).getByRole('link', { name: 'Libraries' })).toBeTruthy();
        expect(clientErrors.capture).toHaveBeenCalledTimes(1);
        expect(clientErrors.capture).toHaveBeenCalledWith(
          expect.objectContaining({ kind: 'render', message: 'cannot draw the jobs' }),
        );
        // Going elsewhere through the nav draws the page again.
        view.navigate('/libraries');
        expect(within(screen.getByRole('main')).getByText('drawn')).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'This page hit an error' })).toBeNull();
      });
    }
  });

  it('wide windows have no Menu button', () => {
    render(<Shell>x</Shell>);
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
  });
});
