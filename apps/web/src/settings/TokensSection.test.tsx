import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dateFieldOrder, dateMonthNames, fmtDate } from '../lib/time.ts';

const mocks = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), revoke: vi.fn() }));
vi.mock('../api/client.ts', () => ({
  api: { tokens: mocks },
  isDefinedError: () => false,
  safe: async (p: Promise<unknown>) => {
    try {
      return [null, await p];
    } catch (e) {
      return [e, undefined];
    }
  },
}));

import { TOKEN_SCOPES } from '@transcoda/shared';
import { AuthContext } from '../auth/AuthProvider.tsx';
import { authValue } from '../testing/auth.ts';
import { TokensSection } from './TokensSection.tsx';

const row = {
  id: 't1',
  name: 'ci-bot',
  scopes: ['read', 'plan'],
  effectiveScopes: ['read', 'plan'],
  createdAt: '2026-10-01T10:00:00.000Z',
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
};

beforeEach(() => {
  mocks.list.mockReset().mockResolvedValue([row]);
  mocks.create.mockReset();
  mocks.revoke.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe('TokensSection', () => {
  it('renders rows from list', async () => {
    render(<TokensSection />);
    const name = await screen.findByText('ci-bot');
    const tr = name.closest('tr') as HTMLElement;
    expect(within(tr).getByText('read')).toBeTruthy();
    expect(within(tr).getByText('plan')).toBeTruthy();
  });

  it('shows a stored scope the role no longer grants as not in effect', async () => {
    mocks.list.mockResolvedValue([{ ...row, effectiveScopes: ['read'] }]);
    render(<TokensSection />);
    const tr = (await screen.findByText('ci-bot')).closest('tr') as HTMLElement;
    expect(within(tr).getByText('read').className).toBe('scope-tag');
    const plan = within(tr).getByText('plan');
    expect(plan.className).toBe('scope-tag is-inactive');
    expect(plan.textContent).toBe('plan (not in effect)');
    expect(plan.getAttribute('title')).toBe("Not in effect: your role doesn't grant it");
  });

  it('names the columns in sentence case and capitalises "Never" like every value (L6, L16)', async () => {
    render(<TokensSection />);
    const tr = (await screen.findByText('ci-bot')).closest('tr') as HTMLElement;
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Name',
      'Scopes',
      'Created',
      'Expires',
      'Last used',
      'Actions',
    ]);
    // Never expires, never used.
    expect(within(tr).getAllByText('Never')).toHaveLength(2);
    expect(within(tr).queryByText('never')).toBeNull();
  });

  it('shows the shared loading state while the list loads (L12)', () => {
    mocks.list.mockReturnValue(new Promise(() => {}));
    render(<TokensSection />);
    expect(screen.getByText('Loading…').classList.contains('loading')).toBe(true);
  });

  it("offers only the scopes the person's role grants", async () => {
    const scopeBoxes = () =>
      within(screen.getByRole('group', { name: 'Scopes' }))
        .getAllByRole('checkbox')
        .map((c) => c.getAttribute('aria-label'));
    render(
      <AuthContext.Provider value={authValue({ role: 'admin' })}>
        <TokensSection />
      </AuthContext.Provider>,
    );
    await screen.findByText('ci-bot');
    expect(scopeBoxes()).toEqual([...TOKEN_SCOPES]);
    expect(screen.getByText(/add, change and remove libraries/)).toBeTruthy();
    cleanup();
    render(
      <AuthContext.Provider value={authValue({ role: 'operator' })}>
        <TokensSection />
      </AuthContext.Provider>,
    );
    await screen.findByText('ci-bot');
    expect(scopeBoxes()).toEqual([
      'read',
      'plan',
      'jobs:create',
      'jobs:manage',
      'jobs:approve',
      'metrics',
    ]);
  });

  it('shows the plaintext token once after create and reloads the list', async () => {
    mocks.create.mockResolvedValue({ ...row, id: 't2', name: 'new', token: 'tcd_secretvalue' });
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'new' } });
    fireEvent.click(screen.getByLabelText('read'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByText('tcd_secretvalue')).toBeTruthy();
    expect(screen.getAllByText('tcd_secretvalue')).toHaveLength(1);
    expect(screen.getByText(/won't be shown again/i)).toBeTruthy();
    expect(mocks.create).toHaveBeenCalledWith({ name: 'new', scopes: ['read'] });
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: "I've saved it" }));
    expect(screen.queryByText('tcd_secretvalue')).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('resets the copied state when the reveal is dismissed', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mocks.create
      .mockResolvedValueOnce({ ...row, id: 't2', name: 'one', token: 'tcd_one' })
      .mockResolvedValueOnce({ ...row, id: 't3', name: 'two', token: 'tcd_two' });
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    const create = async (name: string) => {
      fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: name } });
      fireEvent.click(screen.getByLabelText('read'));
      fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    };
    await create('one');
    await screen.findByText('tcd_one');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "I've saved it" }));
    expect(screen.getByRole('status').textContent).toBe('');
    await create('two');
    await screen.findByText('tcd_two');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  });

  describe('Copy on plain http (no navigator.clipboard)', () => {
    function setExecCommand(value: unknown) {
      Object.defineProperty(document, 'execCommand', { value, configurable: true, writable: true });
    }
    beforeEach(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    });
    afterEach(() => setExecCommand(undefined));

    async function revealToken() {
      mocks.create.mockResolvedValue({ ...row, id: 't2', name: 'new', token: 'tcd_secretvalue' });
      render(<TokensSection />);
      await screen.findByText('ci-bot');
      fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'new' } });
      fireEvent.click(screen.getByLabelText('read'));
      fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
      await screen.findByText('tcd_secretvalue');
    }

    it('copies through execCommand', async () => {
      const exec = vi.fn().mockReturnValue(true);
      setExecCommand(exec);
      await revealToken();
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
      expect(exec).toHaveBeenCalledWith('copy');
    });

    it('selects the token and says which keys to press when copying is impossible', async () => {
      setExecCommand(vi.fn().mockReturnValue(false));
      await revealToken();
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(await screen.findByText(/^Selected\. Press (⌘C|Ctrl\+C) to copy\.$/)).toBeTruthy();
      expect(window.getSelection()?.toString()).toBe('tcd_secretvalue');
      expect(screen.queryByText(/copy failed/i)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    });
  });

  it('revokes an active token from its "…" menu, then reloads', async () => {
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for ci-bot' }));
    const item = screen.getByRole('menuitem', { name: 'Revoke' });
    expect(item.className).toContain('row-menu-danger');
    fireEvent.click(item);
    await waitFor(() => expect(mocks.revoke).toHaveBeenCalledWith({ id: 't1' }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
  });

  it('does not offer revoke for revoked tokens', async () => {
    mocks.list.mockResolvedValue([{ ...row, revokedAt: '2026-10-02T10:00:00.000Z' }]);
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    expect(screen.queryByRole('button', { name: /^Actions for / })).toBeNull();
  });

  describe('Expires', () => {
    // A fixed today; only Date is faked, so promises and timers still run.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 10, 28, 9, 30));
    });
    afterEach(() => vi.useRealTimers());

    async function fill() {
      mocks.create.mockResolvedValue({ ...row, token: 'tcd_x' });
      render(<TokensSection />);
      await screen.findByText('ci-bot');
      fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'n' } });
      fireEvent.click(screen.getByLabelText('read'));
    }
    const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).toISOString();
    const endOf = (y: number, m: number, d: number) =>
      new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
    async function createWith(expiresAt?: string) {
      fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
      await waitFor(() => expect(mocks.create).toHaveBeenCalled());
      expect(mocks.create).toHaveBeenCalledWith({
        name: 'n',
        scopes: ['read'],
        ...(expiresAt ? { expiresAt } : {}),
      });
    }

    it('offers quick choices, Never by default, with no native date input', async () => {
      await fill();
      const group = screen.getByRole('radiogroup', { name: 'Expires' });
      expect(
        within(group)
          .getAllByRole('radio')
          .map((r) => r.textContent),
      ).toEqual(['30 days', '90 days', '1 year', 'Never', 'Custom date']);
      expect(screen.getByRole('radio', { name: 'Never' }).getAttribute('aria-checked')).toBe(
        'true',
      );
      expect(document.querySelector('input[type="date"]')).toBeNull();
      expect(screen.getByText('The token never expires.')).toBeTruthy();
      await createWith();
    });

    it.each([
      ['30 days', [2026, 12, 28]],
      ['90 days', [2027, 2, 26]],
      ['1 year', [2027, 11, 28]],
    ] as const)('%s shows the exact day and sends the end of it', async (label, [y, m, d]) => {
      await fill();
      fireEvent.click(screen.getByRole('radio', { name: label }));
      expect(screen.getByText(`Works until the end of ${fmtDate(day(y, m, d))}.`)).toBeTruthy();
      await createWith(endOf(y, m, d));
    });

    it('a custom date starts from the day picked so far and sends the end of the day typed', async () => {
      await fill();
      fireEvent.click(screen.getByRole('radio', { name: '90 days' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Custom date' }));
      expect((screen.getByLabelText('Day') as HTMLInputElement).value).toBe('26');
      expect((screen.getByLabelText('Year') as HTMLInputElement).value).toBe('2027');
      expect(screen.getByRole('button', { name: /^Month/ }).textContent).toBe(dateMonthNames()[1]);
      fireEvent.change(screen.getByLabelText('Day'), { target: { value: '15' } });
      fireEvent.click(screen.getByRole('button', { name: /^Month/ }));
      fireEvent.click(screen.getByRole('option', { name: dateMonthNames()[2] ?? 'Mar' }));
      expect(screen.getByText(`Works until the end of ${fmtDate(day(2027, 3, 15))}.`)).toBeTruthy();
      await createWith(endOf(2027, 3, 15));
      // The end of the local day, not of the UTC one (tests run in a non-UTC zone).
      expect(endOf(2027, 3, 15)).not.toBe('2027-03-15T23:59:59.999Z');
    });

    it('lays out day, month and year in the order the app writes dates', async () => {
      await fill();
      fireEvent.click(screen.getByRole('radio', { name: 'Custom date' }));
      const fields = screen.getByRole('group', { name: 'Expiry date' });
      const labels = [...fields.querySelectorAll('label, .listbox-select-label')].map(
        (l) => l.textContent,
      );
      const name = { day: 'Day', month: 'Month', year: 'Year' } as const;
      expect(labels).toEqual(dateFieldOrder().map((p) => name[p]));
    });

    it('a custom day it cannot use is an error, blocks Create token and is not sent', async () => {
      await fill();
      fireEvent.click(screen.getByRole('radio', { name: 'Custom date' }));
      fireEvent.change(screen.getByLabelText('Year'), { target: { value: '2025' } });
      expect(screen.getByRole('alert').textContent).toBe('Pick today or a later day.');
      expect(screen.getByLabelText('Year').getAttribute('aria-invalid')).toBe('true');
      const create = screen.getByRole('button', { name: 'Create token' }) as HTMLButtonElement;
      expect(create.disabled).toBe(true);
      expect(screen.getByText('Fix the expiry date')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('Year'), { target: { value: '20x7' } });
      expect((screen.getByLabelText('Year') as HTMLInputElement).value).toBe('207');
      expect(screen.getByRole('alert').textContent).toBe('Enter a four-digit year.');
      fireEvent.submit(create.closest('form') as HTMLFormElement);
      await act(async () => {});
      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('goes back to Never after a token is created', async () => {
      await fill();
      fireEvent.click(screen.getByRole('radio', { name: '1 year' }));
      await createWith(endOf(2027, 11, 28));
      await screen.findByText('tcd_x');
      fireEvent.click(screen.getByRole('button', { name: "I've saved it" }));
      expect(screen.getByRole('radio', { name: 'Never' }).getAttribute('aria-checked')).toBe(
        'true',
      );
    });
  });

  it('sends scopes in TOKEN_SCOPES order regardless of click order', async () => {
    mocks.create.mockResolvedValue({ ...row, token: 'tcd_x' });
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'n' } });
    fireEvent.click(screen.getByLabelText('jobs:create'));
    fireEvent.click(screen.getByLabelText('read'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create).toHaveBeenCalledWith({ name: 'n', scopes: ['read', 'jobs:create'] });
  });

  it('offers the jobs:approve scope with its hint and sends it with read', async () => {
    mocks.create.mockResolvedValue({ ...row, token: 'tcd_x' });
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    expect(screen.getByText(/approve, reject results/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'approver' } });
    fireEvent.click(screen.getByLabelText('jobs:approve'));
    fireEvent.click(screen.getByLabelText('read'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create).toHaveBeenCalledWith({
      name: 'approver',
      scopes: ['read', 'jobs:approve'],
    });
  });

  it('warns when the workflows:scripts scope is picked', async () => {
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    expect(screen.getByText(/write and change Script node code/)).toBeTruthy();
    expect(screen.queryByText(/This token can write code that runs on your files/)).toBeNull();
    fireEvent.click(screen.getByLabelText('workflows:scripts'));
    expect(screen.getByText(/This token can write code that runs on your files/)).toBeTruthy();
  });

  it('offers the audit:read scope with its hint and sends it alone', async () => {
    mocks.create.mockResolvedValue({ ...row, token: 'tcd_x' });
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    expect(screen.getByText(/who changed what, from where/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'auditor' } });
    fireEvent.click(screen.getByLabelText('audit:read'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create).toHaveBeenCalledWith({ name: 'auditor', scopes: ['audit:read'] });
  });

  it('offers the metrics scope with its hint and sends it alone', async () => {
    mocks.create.mockResolvedValue({ ...row, token: 'tcd_x' });
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    expect(screen.getByText(/counts for Prometheus, Home Assistant/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'prometheus' } });
    fireEvent.click(screen.getByLabelText('metrics'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create).toHaveBeenCalledWith({ name: 'prometheus', scopes: ['metrics'] });
  });

  it('keeps Create token disabled until there is a name and a scope, and says what is missing', async () => {
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    const create = screen.getByRole('button', { name: 'Create token' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    const reason = screen.getByText('Enter a name and pick at least one scope');
    expect(create.getAttribute('aria-describedby')).toBe(reason.id);

    // A whitespace-only name does not count.
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: '   ' } });
    fireEvent.click(screen.getByLabelText('read'));
    expect(create.disabled).toBe(true);
    expect(screen.getByText('Enter a name')).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'ci' } });
    fireEvent.click(screen.getByLabelText('read'));
    expect(create.disabled).toBe(true);
    expect(screen.getByText('Pick at least one scope')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('plan'));
    expect(create.disabled).toBe(false);
    expect(screen.queryByText(/^(Enter|Pick) /)).toBeNull();
    await act(async () => {});
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('marks the name as required with the shared neutral mark, and has no pointless Cancel', async () => {
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    const name = screen.getByLabelText(/^Name/);
    expect(name.getAttribute('aria-required')).toBe('true');
    expect(document.querySelector(`label[for="${name.id}"] .required-mark`)).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

describe('TokensSection inside Settings', () => {
  it('has no page heading of its own; its parts are h3 under the section h2', async () => {
    mocks.create.mockResolvedValue({ ...row, id: 't2', name: 'new', token: 'tcd_x' });
    render(<TokensSection />);
    await screen.findByText('ci-bot');
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'New token' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'new' } });
    fireEvent.click(screen.getByLabelText('read'));
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
    expect(await screen.findByRole('heading', { level: 3, name: '“new” created' })).toBeTruthy();
  });
});
