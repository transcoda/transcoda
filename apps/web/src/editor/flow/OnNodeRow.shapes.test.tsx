import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NodeInfo } from '@transcoda/contract';
import type { JsonValue } from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogFixture } from '../../testing/fixtures/catalog.ts';
import { nodeStateFor } from '../model/issues.ts';
import { OnNodeRow } from './OnNodeRow.tsx';
import type { ZoomLevel } from './use-zoom-level.ts';

afterEach(cleanup);

/**
 * The card's summary for a plugin setting of each shape the inspector has its own control for
 * (#269): a nested object, a list of objects, a discriminated union, a list of numbers and a
 * number choice. The wording itself is pinned in `setting-summary.test.ts`.
 */
const PROPERTIES: Record<string, JsonValue> = {
  server: {
    description: 'Catalog server',
    type: 'object',
    properties: {
      host: { type: 'string', description: 'Host' },
      port: { type: 'integer', description: 'Port' },
    },
  },
  renames: {
    description: 'Renames',
    type: 'array',
    items: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'From' },
        to: { type: 'string', description: 'To' },
      },
    },
  },
  destination: {
    description: 'Destination',
    oneOf: [
      {
        type: 'object',
        properties: {
          kind: { type: 'string', const: 'url' },
          url: { type: 'string', format: 'uri', description: 'URL' },
        },
      },
      {
        type: 'object',
        properties: {
          kind: { type: 'string', const: 'local-folder' },
          path: { type: 'string', description: 'Path' },
        },
      },
    ],
  },
  channels: {
    description: 'Audio channels',
    type: 'array',
    items: { type: 'integer', minimum: 1, maximum: 8 },
  },
  fps: {
    description: 'Frame rate',
    anyOf: [
      { type: 'number', const: 24 },
      { type: 'number', const: 30 },
    ],
  },
};

function defFor(key: string): NodeInfo {
  const base = catalogFixture.byType.get('core:size-gate');
  if (!base) throw new Error('no core:size-gate in the fixture');
  return {
    ...base,
    type: 'archive:copy',
    onNodeSettings: [key],
    settingsSchema: { type: 'object', properties: { [key]: PROPERTIES[key] ?? null } },
  };
}

function row(key: string, value: JsonValue, zoom: ZoomLevel = 'full') {
  const onFocus = vi.fn();
  const view = render(
    <OnNodeRow
      def={defFor(key)}
      instance={{
        id: 'n',
        type: 'archive:copy',
        typeVersion: 1,
        settings: { [key]: value },
        position: { x: 0, y: 0 },
      }}
      state={nodeStateFor('n', [])}
      zoom={zoom}
      readOnly={false}
      onChange={vi.fn()}
      onFocus={onFocus}
    />,
  );
  return { ...view, onFocus };
}

describe('OnNodeRow: summaries of nested, list and union settings', () => {
  it('a nested object reads its inner values, not "set"', () => {
    const { onFocus } = row('server', { host: 'media.example', port: 8080 });
    const button = screen.getByRole('button', {
      name: 'Catalog server · media.example, 8080. Edit in the inspector',
    });
    fireEvent.click(button);
    expect(onFocus).toHaveBeenCalledWith('server');
  });

  it('a list of objects reads its count and first row as text, not a chip of JSON per row', () => {
    const renames = [
      { from: 'intro', to: 'opening' },
      { from: 'outro', to: 'credits' },
    ];
    const { container } = row('renames', renames);
    expect(container.querySelector('.chips-mini')).toBeNull();
    expect(container.querySelector('.tc-onnode-text')?.textContent).toBe(
      'Renames · 2 · intro, opening',
    );
    cleanup();
    expect(row('renames', [], 'compact').container.textContent).toBe('Renames · none');
  });

  it('a discriminated union reads its variant and key value', () => {
    const { container } = row('destination', { kind: 'local-folder', path: '/srv/out' }, 'compact');
    expect(container.textContent).toBe('Destination · Local folder: /srv/out');
    cleanup();
    row('destination', { kind: 'url', url: 'https://cdn.example/in' });
    expect(
      screen.getByRole('button', {
        name: 'Destination · url: https://cdn.example/in. Edit in the inspector',
      }),
    ).toBeTruthy();
  });

  it('a list of numbers is chips, and a number choice reads as its number', () => {
    const { container } = row('channels', [2, 6]);
    expect([...container.querySelectorAll('.chips-mini > span')].map((s) => s.textContent)).toEqual(
      ['2', '6'],
    );
    cleanup();
    expect(row('fps', 30, 'compact').container.textContent).toBe('Frame rate · 30');
  });
});
