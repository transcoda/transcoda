import type { NodeInfo } from '@transcoda/contract';
import { type NodeInstance, nodeOutputsOf, SCRIPT_TYPE } from '@transcoda/shared';
import { useEffect, useState } from 'react';
import { api } from '../api/client.ts';
import { useAsync } from './use-async.ts';
import { useRefetchOn } from './use-refetch-on.ts';

/** Derived from the contract: the web app never imports @transcoda/sdk. */
export type NodeKind = NodeInfo['kind'];
export type PortSpec = NodeInfo['inputs'][number];
export type PortType = PortSpec['type'];

export interface Catalog {
  nodes: NodeInfo[];
  byType: ReadonlyMap<string, NodeInfo>;
  /** Kinds present in the catalogue, in palette order (subworkflow-io excluded). */
  kinds: readonly NodeKind[];
  portType(type: string, portId: string): PortType | null;
}

export const KIND_ORDER = ['trigger', 'condition', 'action', 'finish', 'data'] as const;

/** Script nodes' entries with the outputs their code declares, by the settings object. */
const withOutputs = new WeakMap<object, NodeInfo>();

/**
 * A node's catalogue entry as this node has it: a Script node's outputs are the ones its code's
 * header declares, then Error (`nodeOutputsOf`, docs/script-node.md). Undefined for an unknown type.
 */
export function nodeDef(
  catalog: Pick<Catalog, 'byType'> | null | undefined,
  node: Pick<NodeInstance, 'type' | 'settings'>,
): NodeInfo | undefined {
  const def = catalog?.byType.get(node.type);
  if (!def || node.type !== SCRIPT_TYPE) return def;
  const key = typeof node.settings === 'object' && node.settings !== null ? node.settings : null;
  const known = key ? withOutputs.get(key) : undefined;
  if (known?.version === def.version && known.type === def.type) return known;
  const out = { ...def, outputs: nodeOutputsOf(node.type, def.outputs, node.settings) };
  if (key) withOutputs.set(key, out);
  return out;
}

export function buildCatalog(nodes: NodeInfo[]): Catalog {
  const byType = new Map(nodes.map((n) => [n.type, n] as const));
  const present = new Set(nodes.map((n) => n.kind));
  return {
    nodes,
    byType,
    kinds: KIND_ORDER.filter((k) => present.has(k)),
    portType(type, portId) {
      const node = byType.get(type);
      if (!node) return null;
      const port = [...node.inputs, ...node.outputs].find((p) => p.id === portId);
      return port?.type ?? null;
    },
  };
}

// One nodes.list request shared by every consumer; reload() clears it and refetches everywhere.
let cache: Promise<Catalog> | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function loadCatalog(): Promise<Catalog> {
  cache ??= api.nodes.list().then((r) => buildCatalog(r.nodes));
  return cache;
}

function reloadCatalog(): void {
  cache = null;
  generation++;
  for (const listener of listeners) listener();
}

export function useCatalog(): { catalog: Catalog | null; error: unknown; reload(): void } {
  const [gen, setGen] = useState(generation);
  useEffect(() => {
    const listener = () => setGen(generation);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  // A plugin installed, removed, enabled or stopped changes the nodes the server offers.
  // Every consumer hears it; the first one clears the cache and the rest see it already cleared.
  useRefetchOn(
    (e) => e.type === 'plugins.changed',
    () => {
      if (cache !== null) reloadCatalog();
    },
  );
  const { data, error } = useAsync(loadCatalog, [gen]);
  return { catalog: data ?? null, error, reload: reloadCatalog };
}

/** Tests only: forget the cached catalogue. */
export function resetCatalogCache(): void {
  cache = null;
  generation = 0;
}
