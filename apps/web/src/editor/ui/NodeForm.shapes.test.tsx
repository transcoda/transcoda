import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { NodeInfo } from '@transcoda/contract';
import type { Issue, JsonValue, NodeInstance } from '@transcoda/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeForm } from './NodeForm.tsx';

afterEach(cleanup);

/** A plugin node whose settings use a nested object, a list of objects and the advanced marker. */
const SCHEMA = {
  type: 'object',
  properties: {
    // z.object({ host: z.string(), port: z.number().int() })
    server: {
      type: 'object',
      properties: {
        host: { type: 'string', description: 'Host' },
        port: { type: 'integer', description: 'Port' },
      },
      required: ['host', 'port'],
      description: 'Server',
    },
    // z.array(z.object({ from: z.string(), to: z.string() })).default([])
    renames: {
      default: [],
      type: 'array',
      items: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'From' },
          to: { type: 'string', description: 'To' },
        },
        required: ['from', 'to'],
      },
      description: 'Renames',
    },
    // z.string().optional().meta({ 'x-transcoda-advanced': true })
    userAgent: { type: 'string', description: 'User agent', 'x-transcoda-advanced': true },
  },
  required: ['server'],
} as const satisfies JsonValue;

const def: NodeInfo = {
  type: 'acme:upload',
  version: 1,
  kind: 'action',
  title: 'Upload',
  description: 'Uploads the file.',
  icon: 'upload',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [{ id: 'file', label: 'File', type: 'file' }],
  settingsSchema: SCHEMA,
  onNodeSettings: [],
  finishPhase: null,
  source: { kind: 'plugin', name: 'acme', version: '1.0.0' },
  availability: { available: true },
} as unknown as NodeInfo;

const instance = (settings: Record<string, JsonValue>): NodeInstance => ({
  id: 'up',
  type: def.type,
  typeVersion: 1,
  settings,
  position: { x: 0, y: 0 },
});

const issue = (settingPath: string, message: string): Issue => ({
  severity: 'error',
  code: 'INVALID_SETTINGS',
  message,
  nodeId: 'up',
  settingPath,
});

function form(
  settings: Record<string, JsonValue>,
  opts: { issues?: Issue[]; focusField?: string; onChange?: (v: JsonValue) => void } = {},
) {
  const issues = new Map<string, Issue[]>();
  for (const i of opts.issues ?? []) issues.set(i.settingPath ?? '', [i]);
  return render(
    <NodeForm
      def={def}
      instance={instance(settings)}
      issues={issues}
      readOnly={false}
      onChange={opts.onChange ?? (() => {})}
      focusField={opts.focusField ?? null}
    />,
  );
}

describe('NodeForm with nested settings', () => {
  it("places the server's messages on the inner fields, not on the whole setting", () => {
    form(
      { server: { host: 'a', port: 0 }, renames: [{ from: 'x', to: '' }] },
      { issues: [issue('server.port', 'Too small'), issue('renames.0.to', 'Needs a setting')] },
    );
    const port = screen.getByRole('spinbutton', { name: 'Port' }).closest('[data-field]');
    expect(port?.getAttribute('data-field')).toBe('server.port');
    expect(within(port as HTMLElement).getByText('Too small')).toBeTruthy();
    const server = screen.getByRole('group', { name: 'Server' }).closest('[data-field="server"]');
    expect(server?.querySelectorAll('.tc-field-issue')).toHaveLength(1);
    const row = screen.getByRole('group', { name: 'Renames 1' });
    const to = screen.getByRole('textbox', { name: 'To' }).closest('[data-field]');
    expect(to?.getAttribute('data-field')).toBe('renames.0.to');
    expect(within(row).getByText('Needs a setting')).toBeTruthy();
  });

  it('focuses an inner field asked for by its setting path', () => {
    form({ server: { host: 'a', port: 1 } }, { focusField: 'server.port' });
    expect(document.activeElement).toBe(screen.getByRole('spinbutton', { name: 'Port' }));
  });

  it('an inner edit merges into the stored object', () => {
    const onChange = vi.fn();
    form({ server: { host: 'a', port: 1 } }, { onChange });
    fireEvent.change(screen.getByRole('textbox', { name: 'Host' }), { target: { value: 'b' } });
    expect(onChange).toHaveBeenLastCalledWith({ server: { host: 'b', port: 1 } }, 'server');
  });
});

describe('NodeForm with x-transcoda-advanced', () => {
  it('keeps a marked plugin setting under a closed Advanced that opens for its message', () => {
    form({ server: { host: 'a', port: 1 } });
    const toggle = screen.getByRole('button', { name: 'Advanced' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('textbox', { name: 'User agent' })).toBeNull();
    cleanup();
    form(
      { server: { host: 'a', port: 1 }, userAgent: '' },
      { issues: [issue('userAgent', 'Empty')] },
    );
    expect(screen.getByRole('button', { name: /Advanced/ }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(screen.getByText('Empty')).toBeTruthy();
  });
});
