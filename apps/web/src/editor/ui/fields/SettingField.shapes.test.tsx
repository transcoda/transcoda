import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { JsonValue } from '@transcoda/shared';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listboxButton, listboxValue, pickListboxOption } from '../../../testing/listbox.ts';
import { type FieldDef, fieldsFor } from '../../model/schema-fields.ts';
import { SettingField } from './SettingField.tsx';

afterEach(cleanup);

/**
 * The nested, list and union shapes as zod 4's `toJSONSchema(..., { io: 'input' })` writes them
 * (schema-fields.shapes.test.ts has the zod beside each).
 */
const SCHEMA = {
  type: 'object',
  properties: {
    server: {
      type: 'object',
      properties: {
        host: { type: 'string', description: 'Host' },
        port: { type: 'integer', minimum: 1, maximum: 65535, default: 80, description: 'Port' },
      },
      required: ['host'],
      description: 'Server',
    },
    renames: {
      default: [],
      type: 'array',
      items: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'From' },
          to: { type: 'string', description: 'To' },
          enabled: { type: 'boolean', default: true, description: 'Enabled' },
        },
        required: ['from', 'to'],
      },
      description: 'Renames',
    },
    sizes: {
      type: 'array',
      items: { type: 'integer', minimum: 1, maximum: 8 },
      description: 'Channels',
    },
    fps: {
      default: 30,
      anyOf: [
        { type: 'number', const: 24 },
        { type: 'number', const: 30 },
        { type: 'number', const: 60 },
      ],
      description: 'Frame rate',
    },
    kbps: { type: 'number', enum: [64, 96, 128, 160, 192, 256], description: 'Bitrate' },
    target: {
      oneOf: [
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'folder' },
            path: { type: 'string', description: 'Folder path' },
            retries: { type: 'integer', minimum: 0, maximum: 5, description: 'Retries' },
          },
          required: ['kind', 'path'],
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'url' },
            url: { type: 'string', format: 'uri', description: 'Address' },
            retries: {
              type: 'integer',
              minimum: 0,
              maximum: 5,
              default: 1,
              description: 'Retries',
            },
          },
          required: ['kind', 'url'],
        },
      ],
      description: 'Target',
    },
    label: { type: ['string', 'null'], description: 'Label' },
    mode: { anyOf: [{ type: 'string', enum: ['a', 'b'] }, { type: 'null' }], description: 'Mode' },
  },
  required: ['sizes', 'target', 'label', 'mode'],
} as const satisfies JsonValue;

const fields = fieldsFor(SCHEMA);
const field = (key: string): FieldDef => {
  const f = fields.find((x) => x.key === key);
  if (!f) throw new Error(`no field ${key}`);
  return f;
};

/** A field that keeps its own value, as the forms do; `onChange` sees every value it sends. */
function Harness({
  def,
  initial,
  issues,
  onChange,
}: {
  def: FieldDef;
  initial?: JsonValue;
  issues?: ReadonlyMap<string, string>;
  onChange(v: JsonValue | undefined): void;
}) {
  const [value, setValue] = useState<JsonValue | undefined>(initial);
  return (
    <SettingField
      def={def}
      value={value}
      issue={null}
      {...(issues ? { issues } : {})}
      readOnly={false}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

function show(key: string, initial?: JsonValue, issues?: ReadonlyMap<string, string>) {
  const onChange = vi.fn();
  render(
    <Harness
      def={field(key)}
      {...(initial === undefined ? {} : { initial })}
      {...(issues ? { issues } : {})}
      onChange={onChange}
    />,
  );
  return onChange;
}

describe('a nested object', () => {
  it('is a group named by its label, with a field per property', () => {
    const onChange = show('server');
    const group = screen.getByRole('group', { name: 'Server' });
    fireEvent.change(within(group).getByRole('textbox', { name: 'Host' }), {
      target: { value: 'media.test' },
    });
    expect(onChange).toHaveBeenLastCalledWith({ host: 'media.test' });
    fireEvent.change(within(group).getByRole('spinbutton', { name: 'Port' }), {
      target: { value: '8080' },
    });
    expect(onChange).toHaveBeenLastCalledWith({ host: 'media.test', port: 8080 });
  });

  it('shows a server message under the inner field, and the client check while it exists', () => {
    show('server', { host: '' }, new Map([['port', 'Port is taken']]));
    const port = screen.getByRole('spinbutton', { name: 'Port' });
    const frame = port.closest('[data-field]') as HTMLElement;
    expect(frame.dataset.field).toBe('server.port');
    expect(within(frame).getByText('Port is taken')).toBeTruthy();
    expect(port.getAttribute('aria-invalid')).toBe('true');
  });

  it('an optional object emptied of every value is unset again', () => {
    const onChange = show('server', { host: 'a' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Host' }), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});

describe('a list of objects', () => {
  it('adds a row with the defaults and moves focus into it; Remove goes back to Add', () => {
    const onChange = show('renames');
    const add = screen.getByRole('button', { name: 'Add to Renames' });
    fireEvent.click(add);
    expect(onChange).toHaveBeenLastCalledWith([{ enabled: true }]);
    const row = screen.getByRole('group', { name: 'Renames 1' });
    const from = within(row).getByRole('textbox', { name: 'From' });
    expect(document.activeElement).toBe(from);
    fireEvent.change(from, { target: { value: 'old' } });
    expect(onChange).toHaveBeenLastCalledWith([{ enabled: true, from: 'old' }]);
    fireEvent.click(within(row).getByRole('button', { name: 'Remove Renames 1' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(document.activeElement).toBe(add);
  });

  it("puts a server message under that row's field", () => {
    show(
      'renames',
      [
        { from: 'a', to: 'b' },
        { from: 'c', to: '' },
      ],
      new Map([['1.to', 'Too short']]),
    );
    const row = screen.getByRole('group', { name: 'Renames 2' });
    const to = within(row).getByRole('textbox', { name: 'To' });
    expect(to.closest('[data-field]')?.getAttribute('data-field')).toBe('renames.1.to');
    expect(within(row).getByText('Too short')).toBeTruthy();
    const first = screen.getByRole('group', { name: 'Renames 1' });
    expect(within(first).queryByText('Too short')).toBeNull();
  });
});

describe('a list of numbers', () => {
  it('adds a typed number with Enter, ignores text that is not one, and removes a chip', () => {
    const onChange = show('sizes');
    const input = screen.getByRole('textbox', { name: 'Add to Channels' });
    fireEvent.change(input, { target: { value: 'two' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '6' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: '2.7' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith([6, 2]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove 6' }));
    expect(onChange).toHaveBeenLastCalledWith([2]);
  });
});

describe('a choice of numbers', () => {
  it('is a segmented control at the default that stores numbers, with arrow keys', () => {
    const onChange = show('fps');
    const group = screen.getByRole('radiogroup', { name: 'Frame rate' });
    const thirty = within(group).getByRole('radio', { name: '30' });
    expect(thirty.getAttribute('aria-checked')).toBe('true');
    expect(thirty.tabIndex).toBe(0);
    fireEvent.keyDown(thirty, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith(60);
    expect(document.activeElement).toBe(within(group).getByRole('radio', { name: '60' }));
  });

  it('past five numbers is the app dropdown', () => {
    const onChange = show('kbps');
    const button = listboxButton('Bitrate');
    expect(listboxValue(button)).toBe('—');
    pickListboxOption(button, '192');
    expect(onChange).toHaveBeenLastCalledWith(192);
  });
});

describe('a discriminated union', () => {
  it('picks a variant, then shows its fields with their defaults', () => {
    const onChange = show('target');
    const group = screen.getByRole('radiogroup', { name: 'Target' });
    expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull();
    fireEvent.click(within(group).getByRole('radio', { name: 'url' }));
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'url', retries: 1 });
    fireEvent.change(screen.getByRole('textbox', { name: 'Address' }), {
      target: { value: 'https://hook.test' },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      kind: 'url',
      retries: 1,
      url: 'https://hook.test',
    });
  });

  it('switches by keyboard and keeps a value both variants share in the same form', () => {
    const onChange = show('target', { kind: 'url', url: 'https://hook.test', retries: 3 });
    const url = screen.getByRole('radio', { name: 'url' });
    fireEvent.keyDown(url, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'folder', retries: 3 });
    expect(screen.getByRole('textbox', { name: 'Folder path' })).toBeTruthy();
    expect(screen.getByText('Required')).toBeTruthy();
  });

  it("shows a message for the variant's field under it, and one for the tag on the frame", () => {
    show('target', { kind: 'url', url: 'nope' }, new Map([['url', 'Invalid URL']]));
    const address = screen.getByRole('textbox', { name: 'Address' });
    const frame = address.closest('[data-field]') as HTMLElement;
    expect(frame.dataset.field).toBe('target.url');
    expect(within(frame).getByText('Invalid URL')).toBeTruthy();
  });
});

describe('a required nullable setting', () => {
  it('emptying the input stores null, which reads as not set', () => {
    const onChange = show('label', 'draft');
    fireEvent.change(screen.getByRole('textbox', { name: 'Label' }), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
    const frame = screen.getByRole('textbox', { name: 'Label' }).closest('[data-field]');
    expect(within(frame as HTMLElement).getByText('not set')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set Label to none' })).toBeNull();
  });

  it('"Set to none" stores null for a control that cannot be emptied', () => {
    const onChange = show('mode', 'a');
    fireEvent.click(screen.getByRole('button', { name: 'Set Mode to none' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    const group = screen.getByRole('radiogroup', { name: 'Mode' });
    expect(within(group).queryByRole('radio', { checked: true })).toBeNull();
  });
});
