import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CapabilitiesOutput } from '@transcoda/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

const capabilities = vi.hoisted(() => vi.fn());
vi.mock('../../../api/client.ts', () => ({ api: { system: { capabilities } } }));

import type { FieldDef } from '../../model/schema-fields.ts';
import { EnumField, unavailableNote } from './EnumField.tsx';
import { missingNeeds } from './option-needs.ts';

afterEach(cleanup);

const METHOD: FieldDef = {
  key: 'upscaleMethod',
  label: 'Upscale method',
  unit: null,
  required: false,
  default: 'lanczos',
  spec: { kind: 'enum', options: ['lanczos', 'fsrcnnx', 'anime4k'], control: 'segmented' },
  optionNeeds: { fsrcnnx: 'vulkan', anime4k: 'vulkan' },
  schema: {},
};

const caps = (vulkan: unknown[] | undefined): CapabilitiesOutput =>
  ({
    available: true,
    path: 'ffmpeg',
    version: '8.1',
    encoders: [],
    hwaccels: [],
    filters: [],
    deviceProfiles: [],
    ...(vulkan ? { vulkan } : {}),
  }) as CapabilitiesOutput;

describe('missingNeeds', () => {
  it('vulkan is met by any GPU where libplacebo runs; else the first reason', () => {
    const ok = { gpuId: 'nvidia:0', available: true, device: 'RTX' };
    const bad = { gpuId: 'intel:1', available: false, error: 'VK_ERROR_INITIALIZATION_FAILED' };
    expect(missingNeeds(caps([bad, ok]))).toEqual(new Map());
    expect(missingNeeds(caps([bad]))).toEqual(
      new Map([['vulkan', 'VK_ERROR_INITIALIZATION_FAILED']]),
    );
    expect(missingNeeds(caps(undefined))).toEqual(new Map([['vulkan', 'no Vulkan GPU was found']]));
    expect(
      missingNeeds({ available: false, path: 'ffmpeg', error: 'x', deviceProfiles: [] }),
    ).toEqual(new Map([['vulkan', 'ffmpeg is not available']]));
  });
});

describe('unavailableNote', () => {
  it('one sentence per need, naming its options', () => {
    const missing = new Map([['vulkan', 'no Vulkan GPU was found']]);
    const opts = [
      { value: 'lanczos', label: 'Lanczos' },
      { value: 'fsrcnnx', label: 'FSRCNNX' },
    ];
    expect(unavailableNote(opts, { fsrcnnx: 'vulkan' }, missing)).toBe(
      'FSRCNNX needs a Vulkan GPU: no Vulkan GPU was found.',
    );
    expect(unavailableNote(opts, { fsrcnnx: 'vulkan' }, new Map())).toBeNull();
  });
});

describe('EnumField with option needs', () => {
  it('shows the shader methods unavailable, with the reason; arrows skip them', async () => {
    capabilities.mockResolvedValue(
      caps([{ gpuId: null, available: false, error: 'only a software Vulkan device (llvmpipe)' }]),
    );
    const onChange = vi.fn();
    render(
      <EnumField
        def={METHOD}
        value={undefined}
        onChange={onChange}
        issue={null}
        readOnly={false}
      />,
    );
    expect(
      await screen.findByText(
        'FSRCNNX and Anime4K need a Vulkan GPU: only a software Vulkan device (llvmpipe).',
      ),
    ).toBeTruthy();
    const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLButtonElement;
    expect([radio('Lanczos'), radio('FSRCNNX'), radio('Anime4K')].map((b) => b.disabled)).toEqual([
      false,
      true,
      true,
    ]);
    expect(radio('FSRCNNX').title).toBe('only a software Vulkan device (llvmpipe)');
    fireEvent.keyDown(radio('Lanczos'), { key: 'ArrowRight' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a stored choice that cannot run stays checked, and Tab reaches the first that can', async () => {
    capabilities.mockResolvedValue(caps([]));
    render(
      <EnumField def={METHOD} value="fsrcnnx" onChange={vi.fn()} issue={null} readOnly={false} />,
    );
    await screen.findByText(/need a Vulkan GPU/);
    const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLButtonElement;
    expect(radio('FSRCNNX').getAttribute('aria-checked')).toBe('true');
    expect([radio('Lanczos'), radio('FSRCNNX'), radio('Anime4K')].map((b) => b.tabIndex)).toEqual([
      0, -1, -1,
    ]);
  });

  it('a retry that succeeds reaches the fields whose fetch failed', async () => {
    vi.resetModules();
    const fresh = await import('./EnumField.tsx');
    capabilities.mockRejectedValueOnce(new Error('offline'));
    const props = {
      def: METHOD,
      value: undefined,
      onChange: vi.fn(),
      issue: null,
      readOnly: false,
    };
    const first = render(<fresh.EnumField {...props} />);
    await vi.waitFor(() => expect(capabilities).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0)); // the failed fetch settles
    capabilities.mockResolvedValue(caps([]));
    render(<fresh.EnumField {...props} />);
    await vi.waitFor(() =>
      expect(first.container.textContent).toContain('need a Vulkan GPU: no Vulkan GPU was found'),
    );
  });
});
