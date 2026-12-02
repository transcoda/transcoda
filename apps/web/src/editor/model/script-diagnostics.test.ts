import { describe, expect, it } from 'vitest';
import { scriptHeaderDiagnostics } from './script-diagnostics.ts';

describe('scriptHeaderDiagnostics', () => {
  it('places each header problem on its line, with the message validation gives', () => {
    const text = '// @output big\n// @param n date\n// @output big\nfunction decide() {}';
    const d = scriptHeaderDiagnostics(text);
    expect(d.map((x) => [text.slice(x.from, x.to), x.message])).toEqual([
      ['// @param n date', '@param n needs a type: number, text or boolean'],
      ['// @output big', '"big" is declared twice'],
    ]);
    expect(d[1]?.from).toBe(text.lastIndexOf('// @output big'));
    expect(d.every((x) => x.severity === 'error')).toBe(true);
  });

  it('puts a problem with the whole header on the first line', () => {
    const text = 'function decide() {}\n';
    expect(scriptHeaderDiagnostics(text)).toEqual([
      {
        from: 0,
        to: 'function decide() {}'.length,
        severity: 'error',
        message:
          'declare at least one output with // @output <id>, or a value with // @value <id> <type>',
      },
    ]);
  });

  it('has nothing to say about empty code or a good header', () => {
    expect(scriptHeaderDiagnostics('  \n')).toEqual([]);
    expect(scriptHeaderDiagnostics('// @output a\nfunction decide() {}')).toEqual([]);
  });

  it('marks the last line to its end', () => {
    const text = '// @output a\n// @nope';
    const [d] = scriptHeaderDiagnostics(text);
    expect(d && text.slice(d.from, d.to)).toBe('// @nope');
  });
});
