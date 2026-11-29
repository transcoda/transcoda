import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  libraries: { list: vi.fn(), create: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { renderAt } from '../../testing/render.tsx';
import { CreateLibraryButton } from './CreateLibraryButton.tsx';

beforeEach(() => {
  mocks.libraries.list.mockReset().mockResolvedValue({ libraries: [], clock: null, notices: [] });
  mocks.libraries.create.mockReset();
});
afterEach(cleanup);

describe('CreateLibraryButton (#247)', () => {
  it('opens New library with the path filled in and creates the library there', async () => {
    mocks.libraries.create.mockResolvedValue({ id: 7, name: 'Shows', path: '/media/shows' });
    const onCreated = vi.fn();
    renderAt('/plugins', <CreateLibraryButton path="/media/shows" onCreated={onCreated} />);

    fireEvent.click(screen.getByRole('button', { name: 'Create a library for /media/shows' }));
    const dialog = await screen.findByRole('dialog', { name: 'New library' });
    const inDialog = within(dialog);
    expect((inDialog.getByLabelText(/^Path/) as HTMLInputElement).value).toBe('/media/shows');
    // The name is still the person's to choose.
    expect((inDialog.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('');

    fireEvent.change(inDialog.getByLabelText(/^Name/), { target: { value: 'Shows' } });
    fireEvent.click(inDialog.getByRole('button', { name: 'Create library' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(mocks.libraries.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Shows', path: '/media/shows' }),
    );
    expect(await screen.findByText('Library Shows created')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'New library' })).toBeNull();
  });

  it('inside another form, the dialog is not part of it and its submit stays its own', async () => {
    mocks.libraries.create.mockResolvedValue({ id: 8, name: 'Shows', path: '/media/shows' });
    const outer = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    const onCreated = vi.fn();
    renderAt(
      '/plugins',
      <form aria-label="Plugin settings" onSubmit={outer}>
        <CreateLibraryButton path="/media/shows" onCreated={onCreated} />
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create a library for /media/shows' }));
    const dialog = await screen.findByRole('dialog', { name: 'New library' });
    // A form inside a form is invalid HTML: the browser would submit the inner one natively.
    expect(dialog.closest('form')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Shows' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create library' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(outer).not.toHaveBeenCalled();
  });

  it('Cancel closes the dialog and creates nothing', async () => {
    const onCreated = vi.fn();
    renderAt('/plugins', <CreateLibraryButton path="/media/shows" onCreated={onCreated} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create a library for /media/shows' }));
    const dialog = await screen.findByRole('dialog', { name: 'New library' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New library' })).toBeNull());
    expect(mocks.libraries.create).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
