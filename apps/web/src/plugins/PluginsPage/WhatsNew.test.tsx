import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogOutput } from '../../testing/fixtures/plugins.ts';
import { renderAt } from '../../testing/render.tsx';
import type { Version } from './InstallDialog.tsx';
import { hasNotes, notesVersions, WhatsNew } from './WhatsNew.tsx';

afterEach(cleanup);

const base = catalogOutput().catalogs[0]?.plugins[0]?.versions[0] as Version;
const RELEASES = 'https://github.com/transcoda/transcoda-plugins/releases/tag';

function version(v: string, over: Partial<Version> = {}): Version {
  return { ...base, version: v, releaseUrl: `${RELEASES}/example-v${v}`, ...over };
}

const versions = [
  version('1.0.0', { notes: [{ type: 'new', text: 'First release.' }] }),
  version('1.1.0', {
    notes: [
      { type: 'improved', text: 'Faster lookups.' },
      { type: 'fixed', text: 'Finds a renamed file.' },
    ],
  }),
  version('1.2.0', {
    notes: [
      { type: 'breaking', text: 'Set the server URL again after updating.' },
      { type: 'new', text: 'Adds a Refresh node.' },
    ],
  }),
  version('1.3.0-beta.1', { notes: [{ type: 'new', text: 'Not offered.' }] }),
];

function show(update: string | null, list: readonly Version[] = versions) {
  const onClose = vi.fn();
  renderAt(
    '/plugins',
    <WhatsNew
      title="Example"
      installed="1.0.0"
      update={update}
      versions={list}
      onClose={onClose}
    />,
  );
  return { onClose };
}

describe('notesVersions', () => {
  it('an update: the versions after the installed one up to the offered one, newest first', () => {
    expect(notesVersions(versions, '1.0.0', '1.2.0').map((v) => v.version)).toEqual([
      '1.2.0',
      '1.1.0',
    ]);
  });
  it('the installed version: that version alone', () => {
    expect(notesVersions(versions, '1.1.0', null).map((v) => v.version)).toEqual(['1.1.0']);
  });
});

describe('hasNotes', () => {
  it('needs notes or a release page', () => {
    expect(hasNotes(undefined)).toBe(false);
    expect(hasNotes(version('1.0.0', { notes: [], releaseUrl: null }))).toBe(false);
    expect(hasNotes(version('1.0.0', { notes: [] }))).toBe(true);
    expect(
      hasNotes(version('1.0.0', { notes: [{ type: 'new', text: 'x' }], releaseUrl: null })),
    ).toBe(true);
  });
});

describe('WhatsNew', () => {
  it("an update lists each newer version's notes, newest first, grouped by type, breaking called out, with its release link", () => {
    const { onClose } = show('1.2.0');
    const dialog = screen.getByRole('dialog', { name: "What's new in Example 1.2.0" });
    const headings = within(dialog)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    expect(headings).toEqual(['1.2.0', '1.1.0']);
    const newest = within(dialog).getByRole('region', { name: '1.2.0' });
    const breaking = within(newest).getByRole('note');
    expect(within(breaking).getByRole('heading', { name: 'Breaking changes' })).toBeTruthy();
    expect(breaking.textContent).toContain('Set the server URL again after updating.');
    expect(within(newest).getByRole('heading', { name: 'New' })).toBeTruthy();
    expect(
      within(newest).getByRole('link', { name: 'Example 1.2.0 on GitHub' }).getAttribute('href'),
    ).toBe(`${RELEASES}/example-v1.2.0`);
    const older = within(dialog).getByRole('region', { name: '1.1.0' });
    expect(within(older).queryByRole('note')).toBeNull();
    expect(
      within(older)
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(['Improved', 'Fixed']);
    expect(dialog.textContent).not.toContain('First release.');
    expect(dialog.textContent).not.toContain('Not offered.');
    // Close is where focus starts, and it closes.
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalled();
  });

  it("the installed version shows that version's notes alone", () => {
    show(null);
    const dialog = screen.getByRole('dialog', { name: 'Example 1.0.0' });
    expect(within(dialog).queryByRole('heading', { level: 3 })).toBeNull();
    expect(dialog.textContent).toContain('First release.');
    expect(within(dialog).getByRole('link', { name: 'Example 1.0.0 on GitHub' })).toBeTruthy();
  });

  it('a catalog without notes (an older index) shows only the release link', () => {
    show('1.1.0', [version('1.0.0', { notes: [] }), version('1.1.0', { notes: [] })]);
    const dialog = screen.getByRole('dialog', { name: "What's new in Example 1.1.0" });
    expect(within(dialog).queryAllByRole('heading', { level: 4 })).toEqual([]);
    expect(within(dialog).getByRole('link', { name: 'Example 1.1.0 on GitHub' })).toBeTruthy();
    expect(dialog.textContent).not.toContain('No notes');
  });

  it('neither notes nor a release page says so', () => {
    show('1.1.0', [version('1.1.0', { notes: [], releaseUrl: null })]);
    const dialog = screen.getByRole('dialog', { name: "What's new in Example 1.1.0" });
    expect(dialog.textContent).toContain('No notes for this version.');
    expect(within(dialog).queryByRole('link')).toBeNull();
  });
});
