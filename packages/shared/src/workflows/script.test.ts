import { describe, expect, it } from 'vitest';
import {
  nodeOutputsOf,
  parseScriptHeader,
  SCRIPT_TEMPLATE,
  SCRIPT_TYPE,
  scriptChanges,
  scriptParamValue,
  writesScript,
} from './script.ts';

const node = (id: string, script: string, type = SCRIPT_TYPE) => ({
  id,
  type,
  settings: { script, params: {} },
});

describe('parseScriptHeader', () => {
  it('reads outputs and parameters from the leading comment lines only', () => {
    const h = parseScriptHeader(`
// @output big Big file
// @output small
// just a comment
// @param minGb number Minimum size (GB)
// @param strict boolean
function decide() { return 'big'; }
// @output late Late`);
    expect(h.problems).toEqual([]);
    expect(h.outputs).toEqual([
      { id: 'big', label: 'Big file' },
      { id: 'small', label: 'small' },
    ]);
    expect(h.params).toEqual([
      { id: 'minGb', type: 'number', label: 'Minimum size (GB)' },
      { id: 'strict', type: 'boolean', label: 'strict' },
    ]);
  });

  it('names what is wrong: no output, bad and reserved ids, duplicates, unknown lines', () => {
    expect(parseScriptHeader('function decide() {}').problems).toEqual([
      'declare at least one output with // @output <id>',
    ]);
    const h = parseScriptHeader(
      [
        '// @output 1st',
        '// @output error',
        '// @output a',
        '// @output a',
        '// @param n date',
        '// @inputs x',
      ].join('\n'),
    );
    expect(h.outputs.map((o) => o.id)).toEqual(['a']);
    expect(h.problems).toEqual([
      '@output needs an id of letters, digits and _ that starts with a letter, got "1st"',
      '"error" is the output every script has already; pick another id',
      '"a" is declared twice',
      '@param n needs a type: number, text or boolean',
      'unknown header line @inputs: use @output or @param',
    ]);
  });

  it('caps the outputs at 8', () => {
    const text = Array.from({ length: 9 }, (_, i) => `// @output o${i}`).join('\n');
    const h = parseScriptHeader(text);
    expect(h.outputs).toHaveLength(8);
    expect(h.problems).toEqual(['at most 8 outputs']);
  });

  it('the editor example is a valid header', () => {
    expect(parseScriptHeader(SCRIPT_TEMPLATE).problems).toEqual([]);
  });
});

describe('nodeOutputsOf', () => {
  const own = [{ id: 'error', label: 'Error', type: 'file' }];
  it('puts a Script node’s declared outputs before Error; other nodes keep theirs', () => {
    expect(
      nodeOutputsOf(SCRIPT_TYPE, own, { script: '// @output big Big\n// @output small' }),
    ).toEqual([
      { id: 'big', label: 'Big', type: 'file' },
      { id: 'small', label: 'small', type: 'file' },
      ...own,
    ]);
    expect(nodeOutputsOf(SCRIPT_TYPE, own, null)).toEqual(own);
    expect(nodeOutputsOf('core:remux', own, { script: '// @output big' })).toEqual(own);
  });
});

describe('scriptParamValue', () => {
  const p = (type: 'number' | 'text' | 'boolean') => ({ id: 'x', type, label: 'X' });
  it('checks a value against its declared type; unset is null', () => {
    expect(scriptParamValue(p('number'), 4)).toEqual({ ok: true, value: 4 });
    expect(scriptParamValue(p('number'), '4')).toEqual({
      ok: false,
      message: 'X must be a number',
    });
    expect(scriptParamValue(p('boolean'), true)).toEqual({ ok: true, value: true });
    expect(scriptParamValue(p('boolean'), 1)).toMatchObject({ ok: false });
    expect(scriptParamValue(p('text'), 'a')).toEqual({ ok: true, value: 'a' });
    expect(scriptParamValue(p('text'), 'a'.repeat(1001))).toMatchObject({ ok: false });
    expect(scriptParamValue(p('text'), undefined)).toEqual({ ok: true, value: null });
  });
});

describe('scriptChanges', () => {
  it('compares code byte for byte, by node id', () => {
    const before = {
      nodes: [node('a', 'x'), node('b', 'y'), node('c', 'z'), node('r', '', 'core:remux')],
    };
    const after = { nodes: [node('a', 'x'), node('b', 'y '), node('d', 'z'), node('e', '')] };
    const c = scriptChanges(before, after);
    expect(c).toEqual({ added: ['d'], changed: ['b'], removed: ['c'] });
    expect(writesScript(c)).toBe(true);
  });

  it('removing code, or code left as it was, writes none; a new workflow adds all', () => {
    const g = { nodes: [node('a', 'x')] };
    expect(writesScript(scriptChanges(g, g))).toBe(false);
    const removed = scriptChanges(g, { nodes: [node('a', '')] });
    expect(removed).toEqual({ added: [], changed: [], removed: ['a'] });
    expect(writesScript(removed)).toBe(false);
    expect(scriptChanges(null, g)).toEqual({ added: ['a'], changed: [], removed: [] });
  });
});
