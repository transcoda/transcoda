import { SCRIPT_FACTS_SHAPE } from '@transcoda/shared/script-facts';
import { describe, expect, it } from 'vitest';
import { type ScriptCompletionWhere, scriptCompletions } from './script-completions.ts';

const HEADER = `// @output large Large
// @output other Other
// @param minGb number Minimum size (GB)
// @param strict boolean
`;

/** Completions at the `‸` in `text`. */
function at(text: string, where: ScriptCompletionWhere = 'code', explicit = false) {
  const pos = text.indexOf('‸');
  const result = scriptCompletions(text.replace('‸', ''), pos, where, explicit);
  return result && { ...result, pos, labels: result.options.map((o) => o.label) };
}

describe('scriptCompletions: the header', () => {
  it('offers the three header lines after //', () => {
    const r = at('// @o‸', 'comment');
    expect(r?.labels).toEqual(['@output', '@param', '@value']);
    expect(r?.from).toBe(3);
    expect(r?.options[0]?.apply).toBe('@output ');
    expect(at('// ‸', 'comment')).toBeNull();
    expect(at('// ‸', 'comment', true)?.labels).toContain('@param');
  });

  it('offers the types a @param and a @value take', () => {
    expect(at('// @param minGb ‸', 'comment')?.labels).toEqual(['number', 'text', 'boolean']);
    const value = at('// @value lang la‸', 'comment');
    expect(value?.labels).toEqual(
      expect.arrayContaining(['language', 'language?', 'low|mid|high']),
    );
    expect(value?.from).toBe('// @value lang '.length);
  });

  it('offers nothing in a comment below the header, or in a comment that is not a directive', () => {
    expect(at('function decide() {}\n// @o‸', 'comment')).toBeNull();
    expect(at('// just a note‸', 'comment')).toBeNull();
  });
});

describe('scriptCompletions: facts and params', () => {
  it('lists the facts fields from the shared shape, with their types', () => {
    const r = at(`${HEADER}function decide(facts, params) {\n  return facts.‸`);
    expect(r?.labels).toEqual(Object.keys(SCRIPT_FACTS_SHAPE.fields ?? {}));
    expect(r?.options.find((o) => o.label === 'durationSeconds')).toMatchObject({
      type: 'property',
      detail: 'number',
    });
  });

  it('follows fields, indexes and optional chaining, and filters what is typed', () => {
    expect(at('facts.file.‸')?.labels).toContain('sizeBytes');
    const typed = at('x = facts.file.si‸');
    expect(typed?.from).toBe(typed ? typed.pos - 2 : -1);
    expect(at('facts.audio[0].‸')?.labels).toContain('language');
    expect(at('facts.audio?.[0]?.‸')?.labels).toContain('channels');
    expect(at('facts.library?.‸')?.labels).toEqual(['id', 'name']);
    expect(at('facts.steps.at(-1)')).toBeNull();
  });

  it('offers what an array has after a dot', () => {
    expect(at('facts.audio.‸')?.labels).toEqual(
      expect.arrayContaining(['length', 'find', 'some', 'filter']),
    );
  });

  it('offers nothing for an unknown field, a leaf, or a name that only ends in facts', () => {
    expect(at('facts.nope.‸')).toBeNull();
    expect(at('facts.file.sizeBytes.‸')).toBeNull();
    expect(at('myfacts.‸')).toBeNull();
    expect(at('a.facts.‸')).toBeNull();
  });

  it('lists the parameters the header declares', () => {
    const r = at(`${HEADER}function decide(facts, params) {\n  const m = params.‸`);
    expect(r?.labels).toEqual(['minGb', 'strict']);
    expect(r?.options[0]).toMatchObject({ detail: 'number | null' });
    expect(at(`${HEADER}params.minGb.‸`)).toBeNull();
  });
});

describe('scriptCompletions: the answer', () => {
  it('after return in decide: the output ids and an answer with a reason', () => {
    const r = at(`${HEADER}function decide(facts, params) {\n  return ‸`);
    expect(r?.labels).toEqual(["'large'", "'other'", "{ output: 'large', reason: '' }"]);
  });

  it('with values, decide may answer with them too', () => {
    const r = at(`// @output keep\n// @value tier low|high\nfunction decide() {\n  return ‸`);
    expect(r?.labels).toContain("{ output: 'keep', values: { tier: 'low' } }");
  });

  it('after return in compute: an object with a key per value, of its type', () => {
    const r = at(
      `// @value lang language\n// @value n number?\n// @value ok boolean\nfunction compute() {\n  return ‸`,
    );
    expect(r?.labels).toEqual(["{ lang: 'unknown', n: 0, ok: false }"]);
  });

  it('in a string that answers decide: the output ids', () => {
    expect(at(`${HEADER}  return '‸`, 'string')?.labels).toEqual(['large', 'other']);
    expect(at(`${HEADER}  return gb > 4 ? 'large' : 'o‸`, 'string')?.labels).toEqual([
      'large',
      'other',
    ]);
    expect(at(`${HEADER}  return { output: '‸`, 'string')?.labels).toEqual(['large', 'other']);
    expect(at(`${HEADER}  console.log('‸`, 'string')).toBeNull();
  });

  it('the keys of the object decide and compute return', () => {
    expect(at(`${HEADER}  return { ‸`)?.labels).toEqual(['output', 'reason']);
    expect(
      at(`// @output a\n// @value v text\n  return {\n    output: 'a',\n    ‸`)?.labels,
    ).toEqual(['output', 'reason', 'values']);
    expect(
      at(`// @output a\n// @value v text\n  return { output: 'a', values: { ‸`)?.labels,
    ).toEqual(['v']);
    expect(at(`// @value v text?\nfunction compute() {\n  return { ‸`)?.options[0]).toMatchObject({
      label: 'v',
      detail: 'text?',
    });
    expect(at(`${HEADER}function decide(facts, params) {\n  ‸`)).toBeNull();
  });
});
