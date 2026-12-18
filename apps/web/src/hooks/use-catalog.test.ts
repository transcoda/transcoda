import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nodesFixture } from '../testing/fixtures/catalog.ts';

const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../api/client.ts', () => ({
  api: { nodes: { list: mocks.list } },
  isDefinedError: () => false,
  safe: async (p: Promise<unknown>) => {
    try {
      return [null, await p];
    } catch (e) {
      return [e, undefined];
    }
  },
}));

import { buildCatalog, nodeDef, resetCatalogCache, useCatalog } from './use-catalog.ts';

beforeEach(() => {
  resetCatalogCache();
  mocks.list.mockReset().mockResolvedValue({ nodes: nodesFixture });
});
afterEach(cleanup);

describe('buildCatalog', () => {
  const c = buildCatalog(nodesFixture);

  it('buildCatalog groups core nodes by kind in palette order and excludes subworkflow-io from kinds', () => {
    expect(c.kinds).toEqual(['trigger', 'condition', 'action', 'finish']); // the fixture has no data nodes today
    expect(c.byType.get('core:keep-languages')?.onNodeSettings).toEqual(['languages']);
  });

  it('portType resolves inputs and outputs and returns null for unknown ports', () => {
    expect(c.portType('core:keep-languages', 'language')).toBe('data:language');
    expect(c.portType('core:video-is', 'pass')).toBe('file');
    expect(c.portType('core:video-is', 'nope')).toBeNull();
    expect(c.portType('core:does-not-exist', 'in')).toBeNull();
  });
});

describe('nodeDef', () => {
  it('gives a Script node the outputs its code declares, then Error; other nodes as listed', () => {
    const catalog = buildCatalog(nodesFixture);
    const settings = { script: '// @output big Big\n// @output small', params: {} };
    const def = nodeDef(catalog, { type: 'core:script', settings });
    expect(def?.outputs.map((p) => [p.id, p.label])).toEqual([
      ['big', 'Big'],
      ['small', 'small'],
      ['error', 'Error'],
    ]);
    // The same settings object gives the same entry (React Flow's node data stays stable).
    expect(nodeDef(catalog, { type: 'core:script', settings })).toBe(def);
    expect(nodeDef(catalog, { type: 'core:remux', settings: {} })).toBe(
      catalog.byType.get('core:remux'),
    );
    expect(nodeDef(catalog, { type: 'test:nope', settings: {} })).toBeUndefined();
  });

  it("gives a Script node's values as data outputs, typed, and Next for a compute script", () => {
    const catalog = buildCatalog(nodesFixture);
    const settings = { script: '// @value language language Language\n// @value n number?' };
    expect(
      nodeDef(catalog, { type: 'core:script', settings })?.outputs.map((p) => [p.id, p.type]),
    ).toEqual([
      ['next', 'file'],
      ['error', 'file'],
      ['language', 'data:language'],
      ['n', 'data:number'],
    ]);
  });
});

describe('useCatalog', () => {
  it('useCatalog fetches nodes.list once for two consumers and refetches after reload', async () => {
    const a = renderHook(() => useCatalog());
    const b = renderHook(() => useCatalog());
    await waitFor(() => expect(a.result.current.catalog).not.toBeNull());
    await waitFor(() => expect(b.result.current.catalog).not.toBeNull());
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(a.result.current.catalog?.byType.has('core:keep-languages')).toBe(true);

    act(() => a.result.current.reload());
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(b.result.current.catalog).not.toBeNull());
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it('surfaces a nodes.list failure as error with a null catalog', async () => {
    const failure = new TypeError('Failed to fetch');
    mocks.list.mockRejectedValue(failure);
    const { result } = renderHook(() => useCatalog());
    await waitFor(() => expect(result.current.error).toBe(failure));
    expect(result.current.catalog).toBeNull();
  });
});
