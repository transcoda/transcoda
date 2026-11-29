import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NodeInfo } from '@transcoda/contract';
import type { Issue, JsonValue, NodeInstance } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLibrariesCache } from '../../hooks/use-libraries.ts';
import { catalogFixture } from '../../testing/fixtures/catalog.ts';
import {
  anyListbox,
  findListboxButton,
  listboxButton,
  listboxOptions,
  listboxSelected,
  listboxValue,
  pickListboxOption,
} from '../../testing/listbox.ts';
import { NEEDS_A_SETTING, nodeStateFor } from '../model/issues.ts';
import { OnNodeRow } from './OnNodeRow.tsx';
import type { ZoomLevel } from './use-zoom-level.ts';

const mocks = vi.hoisted(() => ({ librariesList: vi.fn() }));
vi.mock('../../api/client.ts', () => ({ api: { libraries: { list: mocks.librariesList } } }));

const lib = (id: string, name: string) => ({ id, name });
const libraries = [lib('l1', 'Shows'), lib('l2', 'Movies'), lib('l3', 'Anime')];

beforeEach(() => {
  resetLibrariesCache();
  mocks.librariesList.mockReset().mockResolvedValue({ libraries });
});
afterEach(cleanup);

/** The select sits in a wrapper React Flow leaves alone: no drag, pan, node keys or wheel zoom. */
const onCanvas = (button: HTMLElement) => {
  const wrapper = button.closest('.listbox-select');
  return ['nodrag', 'nopan', 'nokey', 'nowheel'].every((c) => wrapper?.classList.contains(c));
};

function defOf(type: string): NodeInfo {
  const def = catalogFixture.byType.get(type);
  if (!def) throw new Error(`no ${type} in the fixture`);
  return def;
}

function instance(type: string, settings: JsonValue): NodeInstance {
  return { id: 'n', type, typeVersion: 1, settings, position: { x: 0, y: 0 } };
}

function row(
  def: NodeInfo,
  settings: JsonValue,
  opts: { zoom?: ZoomLevel; issues?: Issue[]; readOnly?: boolean } = {},
) {
  const onChange = vi.fn();
  const onFocus = vi.fn();
  const view = render(
    <OnNodeRow
      def={def}
      instance={instance(def.type, settings)}
      state={nodeStateFor('n', opts.issues ?? [])}
      zoom={opts.zoom ?? 'full'}
      readOnly={opts.readOnly ?? false}
      onChange={onChange}
      onFocus={onFocus}
    />,
  );
  return { ...view, onChange, onFocus };
}

const encodeSettings = {
  codec: 'hevc',
  encoder: 'libx265',
  quality: 24,
  preset: 'medium',
  skipIf: 'already-target-codec',
};

describe('OnNodeRow', () => {
  it('encode-video shows a "Quality (CRF)" number input on the card bound to settings.quality', () => {
    const { onChange } = row(defOf('core:encode-video'), encodeSettings);
    const input = screen.getByRole('spinbutton', { name: 'Quality (CRF)' }) as HTMLInputElement;
    expect(input.value).toBe('24');
    expect(input.min).toBe('0');
    expect(input.max).toBe('63');
    expect(input.classList).toContain('nodrag');
    expect(input.classList).toContain('nopan');
    expect(input.classList).toContain('tc-onnode-input');
    fireEvent.change(input, { target: { value: '22' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...encodeSettings, quality: 22 });
  });

  it('encode-video in bitrate mode shows the target bitrate on the card instead of the quality', () => {
    const settings = { ...encodeSettings, rateControl: 'bitrate', bitrateKbps: 4000 };
    const { onChange } = row(defOf('core:encode-video'), settings);
    expect(screen.queryByRole('spinbutton', { name: 'Quality (CRF)' })).toBeNull();
    const input = screen.getByRole('spinbutton', {
      name: 'Target bitrate (kb/s)',
    }) as HTMLInputElement;
    expect(input.value).toBe('4000');
    fireEvent.change(input, { target: { value: '3500' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...settings, bitrateKbps: 3500 });
  });

  it('a typed value that is not a number is not applied; an out-of-range one names the bound', () => {
    const { onChange, rerender, onFocus } = row(defOf('core:encode-video'), encodeSettings);
    const input = screen.getByRole('spinbutton', { name: 'Quality (CRF)' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    expect(onChange).not.toHaveBeenCalled();
    rerender(
      <OnNodeRow
        def={defOf('core:encode-video')}
        instance={instance('core:encode-video', { ...encodeSettings, quality: 70 })}
        state={nodeStateFor('n', [])}
        zoom="full"
        readOnly={false}
        onChange={onChange}
        onFocus={onFocus}
      />,
    );
    expect(input.title).toBe('Must be at most 63');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('the number can be cleared while typing; leaving it empty brings the stored value back', () => {
    const { onChange, rerender, onFocus } = row(defOf('core:encode-video'), encodeSettings);
    const input = screen.getByRole('spinbutton', { name: 'Quality (CRF)' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(input.value).toBe('24');
    // A value changed from outside (undo) replaces the text.
    fireEvent.change(input, { target: { value: '' } });
    rerender(
      <OnNodeRow
        def={defOf('core:encode-video')}
        instance={instance('core:encode-video', { ...encodeSettings, quality: 30 })}
        state={nodeStateFor('n', [])}
        zoom="full"
        readOnly={false}
        onChange={onChange}
        onFocus={onFocus}
      />,
    );
    expect(input.value).toBe('30');
  });

  it('size-gate shows "Saved at least (%)" with its value', () => {
    row(defOf('core:size-gate'), { minSavingPercent: 15 });
    const input = screen.getByRole('spinbutton', {
      name: 'Saved at least (%)',
    }) as HTMLInputElement;
    expect(input.value).toBe('15');
  });

  it('size-gate moves in whole percent: step 1, a stored fraction shows rounded, typed fractions round', () => {
    const { onChange } = row(defOf('core:size-gate'), { minSavingPercent: 11.581583 });
    const input = screen.getByRole('spinbutton', {
      name: 'Saved at least (%)',
    }) as HTMLInputElement;
    expect(input.getAttribute('step')).toBe('1');
    expect(input.value).toBe('12');
    fireEvent.change(input, { target: { value: '7.6' } });
    expect(onChange).toHaveBeenLastCalledWith({ minSavingPercent: 8 });
  });

  it('size-gate summary below full zoom shows whole percent', () => {
    const { container } = row(
      defOf('core:size-gate'),
      { minSavingPercent: 11.581583 },
      { zoom: 'compact' },
    );
    expect(container.textContent).toBe('Saved at least (%) · 12');
  });

  it('keep-languages shows the summary chips "en · de · original · untagged" and focuses the inspector field on click', () => {
    const { onFocus, container } = row(defOf('core:keep-languages'), {
      languages: ['en', 'de'],
      keepOriginal: true,
      keepUntagged: true,
    });
    const chips = [...container.querySelectorAll('.chips-mini > span')].map((c) => c.textContent);
    expect(chips).toEqual(['en', 'de', 'original', 'untagged']);
    expect(container.querySelector('.chips-mini > span')?.getAttribute('title')).toBe('English');
    const summary = screen.getByRole('button', {
      name: 'Languages to keep: en · de · original · untagged. Edit in the inspector',
    });
    fireEvent.click(summary);
    expect(onFocus).toHaveBeenCalledWith('languages');
  });

  it('keep-languages leaves out "original" and "untagged" when they are off and caps the chips at 4', () => {
    const { container } = row(defOf('core:keep-languages'), {
      languages: ['en', 'de', 'fr', 'es', 'it'],
      keepOriginal: false,
      keepUntagged: false,
    });
    const chips = [...container.querySelectorAll('.chips-mini > span')].map((c) => c.textContent);
    expect(chips).toEqual(['en', 'de', 'fr', 'es', '+1']);
  });

  it('at compact zoom the number control collapses to "Quality (CRF) · 24"', () => {
    const { container } = row(defOf('core:encode-video'), encodeSettings, { zoom: 'compact' });
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.textContent).toBe('Quality (CRF) · 24');
  });

  it('at compact zoom a summary is text only; at icon zoom there is nothing', () => {
    const settings = { languages: ['en', 'de'], keepOriginal: true, keepUntagged: true };
    const { container } = row(defOf('core:keep-languages'), settings, { zoom: 'compact' });
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.textContent).toBe('en · de · original · untagged');
    cleanup();
    const icon = row(defOf('core:keep-languages'), settings, { zoom: 'icon' });
    expect(icon.container.innerHTML).toBe('');
  });

  it('a missing value shows the schema default, muted', () => {
    const { container } = row(defOf('core:encode-video'), {}, { zoom: 'compact' });
    expect(container.textContent).toBe('Quality (CRF) · 24');
    cleanup();
    row(defOf('core:encode-video'), {});
    const input = screen.getByRole('spinbutton', { name: 'Quality (CRF)' }) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('24');
  });

  it('a missing required on-node value shows "needs a setting"', () => {
    const base = defOf('core:size-gate');
    const def: NodeInfo = {
      ...base,
      settingsSchema: {
        type: 'object',
        properties: {
          minSavingPercent: {
            type: 'number',
            minimum: 0,
            maximum: 100,
            description: 'Saved at least (%)',
          },
        },
        required: ['minSavingPercent'],
      },
    };
    const issues = [
      {
        code: 'INVALID_SETTINGS',
        severity: 'error',
        message: NEEDS_A_SETTING,
        nodeId: 'n',
        settingPath: 'minSavingPercent',
      } as Issue,
    ];
    const { container } = row(def, {}, { issues });
    expect(container.textContent).toBe('needs a setting');
    expect(screen.queryByRole('spinbutton')).toBeNull();
  });

  it('a select control for an enum of at most five values', () => {
    const base = defOf('core:encode-video');
    const def: NodeInfo = { ...base, onNodeSettings: ['codec'] };
    const { onChange } = row(def, encodeSettings);
    const select = listboxButton('Target codec');
    expect(onCanvas(select)).toBe(true);
    expect(listboxOptions(select)).toEqual(['HEVC (H.265)', 'H.264', 'AV1']);
    pickListboxOption(select, 'AV1');
    expect(onChange).toHaveBeenLastCalledWith({ ...encodeSettings, codec: 'av1' });
  });

  it('read-only (a past version, the job page flow): the value is text, never a field that looks editable', () => {
    const { container } = row(defOf('core:encode-video'), encodeSettings, { readOnly: true });
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(anyListbox()).toBeNull();
    expect(container.querySelector('.tc-node-summary')?.textContent).toMatch(/^Quality \(CRF\)/);
  });

  it('settings that are not an object render no row', () => {
    const { container } = row(defOf('core:encode-video'), null);
    expect(container.innerHTML).toBe('');
  });

  describe('Library (core:input-library)', () => {
    const def = () => defOf('core:input-library');

    it('is a select of the libraries bound to settings.libraryId, nodrag nopan', async () => {
      const { onChange } = row(def(), { libraryId: 'l2' });
      const select = await findListboxButton('Library');
      expect(onCanvas(select)).toBe(true);
      expect(listboxOptions(select)).toEqual(['Shows', 'Movies', 'Anime']);
      expect(listboxValue(select)).toBe('Movies');
      pickListboxOption(select, 'Anime');
      expect(onChange).toHaveBeenLastCalledWith({ libraryId: 'l3' });
    });

    it('stays a select with more than five libraries', async () => {
      const many = Array.from({ length: 8 }, (_, i) => lib(`x${i}`, `Lib ${i}`));
      mocks.librariesList.mockResolvedValue({ libraries: many });
      row(def(), { libraryId: 'x3' });
      const select = await findListboxButton('Library');
      expect(listboxOptions(select)).toHaveLength(8);
    });

    it('an unset library offers the pick with a placeholder and is marked missing', async () => {
      const { onChange } = row(def(), { libraryId: '' });
      const select = await findListboxButton('Library');
      expect(listboxValue(select)).toBe('—');
      expect(listboxSelected(select)).toBeNull();
      pickListboxOption(select, 'Shows');
      expect(onChange).toHaveBeenLastCalledWith({ libraryId: 'l1' });
    });

    it('a library that no longer exists is kept visible, not silently replaced', async () => {
      row(def(), { libraryId: 'gone' });
      const select = await findListboxButton('Library');
      expect(listboxValue(select)).toBe('Missing library');
      expect(listboxSelected(select)).toBe('Missing library');
    });

    it('while the list loads or when it fails it is the inspector-focusing summary', async () => {
      mocks.librariesList.mockRejectedValue(new Error('offline'));
      const { onFocus } = row(def(), { libraryId: 'l1' });
      const button = await screen.findByRole('button', { name: /Library/ });
      fireEvent.click(button);
      expect(onFocus).toHaveBeenCalledWith('libraryId');
      expect(anyListbox()).toBeNull();
    });

    it('at compact zoom it collapses to "Library · Shows"; at icon zoom nothing', async () => {
      const { container } = row(def(), { libraryId: 'l1' }, { zoom: 'compact' });
      await waitFor(() => expect(container.textContent).toBe('Library · Shows'));
      expect(screen.queryByRole('button')).toBeNull();
      cleanup();
      const icon = row(def(), { libraryId: 'l1' }, { zoom: 'icon' });
      expect(icon.container.innerHTML).toBe('');
    });

    it('read-only shows the library as text, not a disabled select', async () => {
      const { container } = row(def(), { libraryId: 'l1' }, { readOnly: true });
      await waitFor(() =>
        expect(container.querySelector('.tc-node-summary')?.textContent).toMatch(/^Library/),
      );
      expect(anyListbox()).toBeNull();
    });
  });

  describe('Default audio (core:set-default-track)', () => {
    const def = () => defOf('core:set-default-track');
    const base = { audioLanguages: ['ja', 'en', 'de'], subtitleLanguages: ['en'] };

    it('is a select of at most five languages editing only the first entry', () => {
      const { onChange } = row(def(), base);
      const select = listboxButton('Default audio');
      expect(onCanvas(select)).toBe(true);
      const options = listboxOptions(select);
      expect(options.length).toBeLessThanOrEqual(5);
      expect(listboxValue(select)).toBe('Japanese');
      // The node's own list comes first, then common languages.
      expect(options.slice(0, 3)).toEqual(['Japanese', 'English', 'German']);
      pickListboxOption(select, 'French');
      // Only the first entry changes; the rest of the list and the other fields stay.
      expect(onChange).toHaveBeenLastCalledWith({ ...base, audioLanguages: ['fr', 'en', 'de'] });
    });

    it('picking a language that is already later in the list does not duplicate it', () => {
      const { onChange } = row(def(), base);
      pickListboxOption(listboxButton('Default audio'), 'German');
      expect(onChange).toHaveBeenLastCalledWith({ ...base, audioLanguages: ['de', 'en'] });
    });

    it('stays at five options with a long list; an empty list offers a placeholder', () => {
      row(def(), { audioLanguages: ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7'] });
      expect(listboxOptions(listboxButton('Default audio'))).toHaveLength(5);
      cleanup();
      const { onChange } = row(def(), { audioLanguages: [] });
      const select = listboxButton('Default audio');
      expect(listboxValue(select)).toBe('—');
      pickListboxOption(select, 'English');
      expect(onChange).toHaveBeenLastCalledWith({ audioLanguages: ['en'] });
    });

    it('at compact zoom it collapses to "Default audio · ja"', () => {
      const { container } = row(def(), base, { zoom: 'compact' });
      expect(anyListbox()).toBeNull();
      expect(container.textContent).toBe('Default audio · ja');
    });

    it('keep-languages and reorder-tracks are still chips only, never a select', () => {
      row(defOf('core:keep-languages'), {
        languages: ['en'],
        keepOriginal: true,
        keepUntagged: true,
      });
      expect(anyListbox()).toBeNull();
      expect(screen.getByRole('button', { name: /^Languages to keep:/ })).toBeTruthy();
      cleanup();
      row(defOf('core:reorder-tracks'), { languages: ['en', 'de'] });
      expect(anyListbox()).toBeNull();
    });
  });
});
