import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { NodeInfo } from '@transcoda/contract';
import type { JsonValue } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLibrariesCache } from '../../../hooks/use-libraries.ts';
import { catalogFixture } from '../../../testing/fixtures/catalog.ts';
import {
  allListboxButtons,
  findListboxButton,
  listboxOptions,
  listboxSelected,
  listboxValue,
  pickListboxOption,
} from '../../../testing/listbox.ts';
import { OnNodeRow } from '../../flow/OnNodeRow.tsx';
import { nodeStateFor } from '../../model/issues.ts';
import { NodeForm } from '../NodeForm.tsx';

const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../../api/client.ts', () => ({ api: { libraries: { list: mocks.list } } }));

const libraries = [
  { id: 'l1', name: 'Shows' },
  { id: 'l2', name: 'Movies' },
];
const def = catalogFixture.byType.get('core:input-library') as NodeInfo;
const instance = (libraryId: string) => ({
  id: 'n',
  type: 'core:input-library',
  typeVersion: 1,
  settings: { libraryId },
  position: { x: 0, y: 0 },
});

function form(libraryId: string, readOnly = false) {
  const onChange = vi.fn();
  render(
    <NodeForm
      def={def}
      instance={instance(libraryId)}
      issues={new Map()}
      readOnly={readOnly}
      onChange={onChange}
      focusField={null}
    />,
  );
  return onChange;
}

beforeEach(() => {
  resetLibrariesCache();
  mocks.list.mockReset().mockResolvedValue({ libraries });
});
afterEach(cleanup);

describe('inspector Library field', () => {
  it('is a select of library names (not ids) that sets libraryId', async () => {
    const onChange = form('l1');
    const select = await findListboxButton('Library');
    expect(listboxOptions(select)).toEqual(['Shows', 'Movies']);
    expect(listboxValue(select)).toBe('Shows');
    pickListboxOption(select, 'Movies');
    expect(onChange).toHaveBeenLastCalledWith({ libraryId: 'l2' }, 'libraryId');
  });

  it('keeps a missing library visible with a warning instead of dropping it', async () => {
    form('gone');
    const select = await findListboxButton('Library');
    expect(listboxValue(select)).toBe('Missing library');
    expect(listboxSelected(select)).toBe('Missing library');
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/no longer exists/i)).toBeTruthy();
  });

  it('read-only disables it; a failed list falls back to the plain text field', async () => {
    form('l1', true);
    expect((await findListboxButton('Library')).disabled).toBe(true);
    cleanup();
    resetLibrariesCache();
    mocks.list.mockRejectedValue(new Error('offline'));
    form('l1');
    const input = (await screen.findByRole('textbox', { name: 'Library' })) as HTMLInputElement;
    expect(input.value).toBe('l1');
  });

  it('the card and the inspector share one list: one fetch', async () => {
    render(
      <>
        <OnNodeRow
          def={def}
          instance={instance('l1')}
          state={nodeStateFor('n', [])}
          zoom="full"
          readOnly={false}
          onChange={() => {}}
          onFocus={() => {}}
        />
        <NodeForm
          def={def}
          instance={instance('l1')}
          issues={new Map()}
          readOnly={false}
          onChange={(_: JsonValue) => {}}
          focusField={null}
        />
      </>,
    );
    await waitFor(() => expect(allListboxButtons('Library')).toHaveLength(2));
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });
});
