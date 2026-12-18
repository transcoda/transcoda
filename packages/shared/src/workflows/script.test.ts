import { describe, expect, it } from 'vitest';
import {
  nodeOutputsOf,
  parseScriptHeader,
  SCRIPT_TEMPLATE,
  SCRIPT_TYPE,
  SCRIPT_VALUE_TEMPLATE,
  scriptChanges,
  scriptEntry,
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
      'declare at least one output with // @output <id>, or a value with // @value <id> <type>',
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
      'unknown header line @inputs: use @output, @param or @value',
    ]);
    expect(h.problemLines).toEqual([0, 1, 3, 4, 5]);
  });

  it('places each problem on its line, or on the header as a whole', () => {
    const h = parseScriptHeader('\n// a comment\n// @param x date\nfunction decide() {}');
    expect(h.problems).toHaveLength(2);
    expect(h.problemLines).toEqual([2, null]);
  });

  it('reads values: types, choices, nullable, labels', () => {
    const h = parseScriptHeader(
      [
        '// @output keep Keep',
        '// @value language language Original language',
        '// @value bitrate number? Target bitrate',
        '// @value tier low|mid|high',
        '// @value title text',
        '// @value hdr boolean? HDR',
      ].join('\n'),
    );
    expect(h.problems).toEqual([]);
    expect(h.values).toEqual([
      {
        id: 'language',
        type: 'language',
        options: [],
        nullable: false,
        label: 'Original language',
      },
      { id: 'bitrate', type: 'number', options: [], nullable: true, label: 'Target bitrate' },
      {
        id: 'tier',
        type: 'choice',
        options: ['low', 'mid', 'high'],
        nullable: false,
        label: 'tier',
      },
      { id: 'title', type: 'text', options: [], nullable: false, label: 'title' },
      { id: 'hdr', type: 'boolean', options: [], nullable: true, label: 'HDR' },
    ]);
    expect(scriptEntry(h)).toBe('decide');
  });

  it('names what is wrong with a value line', () => {
    const h = parseScriptHeader(
      [
        '// @value 9x number',
        '// @value next number',
        '// @value error text',
        '// @value size bytes',
        '// @value tier Low|high',
        '// @value pick a|a',
        '// @value ok number',
        '// @param ok text',
      ].join('\n'),
    );
    expect(h.values.map((v) => v.id)).toEqual(['ok']);
    expect(h.problems).toEqual([
      '@value needs an id of letters, digits and _ that starts with a letter, got "9x"',
      '"next" is the name of a script\'s own output; pick another id',
      '"error" is the name of a script\'s own output; pick another id',
      '@value size needs a type: text, number, boolean, language, or options such as low|high',
      '@value tier a choice\'s options are lower-case letters, digits, _ and -, got "Low"',
      '@value pick a choice names an option twice',
      '"ok" is declared twice',
    ]);
  });

  it('a header with values and no output only computes; at most 8 values', () => {
    const h = parseScriptHeader('// @value a number');
    expect(h.problems).toEqual([]);
    expect(scriptEntry(h)).toBe('compute');
    const many = parseScriptHeader(
      Array.from({ length: 9 }, (_, i) => `// @value v${i} number`).join('\n'),
    );
    expect(many.values).toHaveLength(8);
    expect(many.problems).toEqual(['at most 8 values']);
  });

  it('caps the outputs at 8', () => {
    const text = Array.from({ length: 9 }, (_, i) => `// @output o${i}`).join('\n');
    const h = parseScriptHeader(text);
    expect(h.outputs).toHaveLength(8);
    expect(h.problems).toEqual(['at most 8 outputs']);
  });

  it('the editor examples are valid headers', () => {
    expect(parseScriptHeader(SCRIPT_TEMPLATE).problems).toEqual([]);
    expect(parseScriptHeader(SCRIPT_VALUE_TEMPLATE).problems).toEqual([]);
    expect(scriptEntry(parseScriptHeader(SCRIPT_VALUE_TEMPLATE))).toBe('compute');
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

  it('adds a data output per value after Error, and Next for a script that only computes', () => {
    const values =
      '// @value language language Language\n// @value tier low|high?\n// @value n number';
    expect(nodeOutputsOf(SCRIPT_TYPE, own, { script: `// @output big Big\n${values}` })).toEqual([
      { id: 'big', label: 'Big', type: 'file' },
      ...own,
      { id: 'language', label: 'Language', type: 'data:language' },
      { id: 'tier', label: 'tier', type: 'data:text' },
      { id: 'n', label: 'n', type: 'data:number' },
    ]);
    expect(nodeOutputsOf(SCRIPT_TYPE, own, { script: '// @value on boolean On' })).toEqual([
      { id: 'next', label: 'Next', type: 'file' },
      ...own,
      { id: 'on', label: 'On', type: 'data:boolean' },
    ]);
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
