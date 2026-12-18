import { describe, expect, it } from 'vitest';
import { acceptScripts, parseScriptChanges } from '../db/repos/scripts.ts';
import { createTestDb } from '../db/testing.ts';
import { type ResolveChild, scriptHash, scriptsIn, unaccepted } from './scripts.ts';
import { bareGraph, node } from './testing.ts';

const script = (id: string, text: string, label?: string) =>
  node(id, 'core:script', { script: text, params: {} }, label ? { label } : {});
const run = (id: string, subworkflowId: string, version: number) =>
  node(id, 'core:run-subworkflow', { subworkflowId, version, overrides: {} });

describe('scriptsIn', () => {
  it('finds the code in a version and in every sub-workflow it pins, each version once', () => {
    const child = {
      name: 'Child',
      graph: bareGraph([script('c', 'child code'), run('back', 'top', 1)]),
    };
    const resolve: ResolveChild = (id) => (id === 'sub' ? child : null);
    const refs = scriptsIn(
      {
        id: 'top',
        name: 'Top',
        version: 3,
        graph: bareGraph([
          script('a', 'top code', 'Check'),
          script('empty', ''),
          run('r1', 'sub', 2),
          run('r2', 'sub', 2),
          run('gone', 'missing', 1),
        ]),
      },
      resolve,
    );
    expect(refs).toEqual([
      {
        workflowId: 'top',
        workflowName: 'Top',
        version: 3,
        nodeId: 'a',
        title: 'Check',
        script: 'top code',
      },
      {
        workflowId: 'sub',
        workflowName: 'Child',
        version: 2,
        nodeId: 'c',
        title: 'Script',
        script: 'child code',
      },
    ]);
  });
});

describe('accepted scripts', () => {
  it('accepts by the hash of the exact text, once', () => {
    const db = createTestDb();
    const at = new Date('2026-11-01T00:00:00.000Z');
    const by = { userId: 'u1', tokenId: null };
    const refs = scriptsIn(
      { id: 'w', name: 'W', version: 1, graph: bareGraph([script('a', 'x'), script('b', 'x ')]) },
      () => null,
    );
    expect(unaccepted(db, refs).map((r) => r.nodeId)).toEqual(['a', 'b']);
    expect(acceptScripts(db, [scriptHash('x'), scriptHash('x')], by, at)).toBe(1);
    expect(acceptScripts(db, [scriptHash('x')], by, at)).toBe(0);
    expect(unaccepted(db, refs).map((r) => r.nodeId)).toEqual(['b']);
  });

  it('reads stored script changes leniently', () => {
    expect(parseScriptChanges(null)).toBeNull();
    expect(parseScriptChanges('not json')).toBeNull();
    expect(parseScriptChanges('{"added":["a"],"changed":[1]}')).toEqual({
      added: ['a'],
      changed: [],
      removed: [],
    });
  });
});
