import { describe, expect, it } from 'vitest';
import {
  checkScriptValues,
  parseScriptValueType,
  type ScriptValue,
  scriptValuePortType,
  scriptValueTypeText,
} from './script-values.ts';

const value = (id: string, type: string): ScriptValue => {
  const parsed = parseScriptValueType(type);
  if (typeof parsed === 'string') throw new Error(parsed);
  return { id, ...parsed, label: id };
};

describe('script values', () => {
  it('maps each type to the port type later nodes take, and writes it back', () => {
    expect(scriptValuePortType(value('a', 'language'))).toBe('data:language');
    expect(scriptValuePortType(value('a', 'number?'))).toBe('data:number');
    expect(scriptValuePortType(value('a', 'low|high'))).toBe('data:text');
    expect(scriptValueTypeText(value('a', 'low|high?'))).toBe('low|high?');
    expect(scriptValueTypeText(value('a', 'boolean'))).toBe('boolean');
  });

  it('checks every declared value; a nullable one may be missing', () => {
    const declared = [value('n', 'number'), value('t', 'text?'), value('on', 'boolean')];
    expect(checkScriptValues(declared, { on: false, n: 0 })).toEqual({
      ok: true,
      values: { n: 0, t: null, on: false },
    });
  });

  it('refuses a wrong type, a missing value, an undeclared one, too much text', () => {
    const declared = [value('n', 'number'), value('t', 'text')];
    expect(checkScriptValues(declared, { n: Number.NaN, t: 'a' })).toMatchObject({
      ok: false,
      message: 'value n must be a number, got NaN',
    });
    expect(checkScriptValues(declared, { n: 1 })).toMatchObject({
      message: 'value t is missing (declare its type with a trailing ? if it may be)',
    });
    expect(checkScriptValues(declared, null)).toMatchObject({ ok: false });
    expect(checkScriptValues(declared, { n: 1, t: 'a', z: 1 })).toMatchObject({
      message: 'the script returned a value "z" it does not declare (n, t)',
    });
    expect(checkScriptValues(declared, { n: 1, t: 'x'.repeat(1001) })).toMatchObject({
      message: 'value t must be at most 1000 characters, got 1001',
    });
    expect(checkScriptValues(declared, { n: 1, t: ['a'] })).toMatchObject({
      message: 'value t must be text, got a list',
    });
    expect(checkScriptValues([value('l', 'language')], { l: 'unknown' })).toEqual({
      ok: true,
      values: { l: 'unknown' },
    });
  });

  it('a value that looks like code is only text', () => {
    const code = '"); process.exit(1); ("';
    expect(checkScriptValues([value('t', 'text')], { t: code })).toEqual({
      ok: true,
      values: { t: code },
    });
  });
});
