import { parseScriptHeader } from '@transcoda/shared';

/** A header problem placed in the code: the shape of CodeMirror's lint `Diagnostic`. */
export interface ScriptDiagnostic {
  from: number;
  to: number;
  severity: 'error';
  message: string;
}

/**
 * The header problems validation reports for this code (`parseScriptHeader`, the parser the server
 * uses), each on the line it is about. A problem with the header as a whole (no output, too many)
 * marks the first line. Empty code has none: the field's placeholder and validation's "write the
 * script" say what to do.
 */
export function scriptHeaderDiagnostics(text: string): ScriptDiagnostic[] {
  if (text.trim() === '') return [];
  const header = parseScriptHeader(text);
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineRange = (line: number) => {
    const from = starts[line] ?? 0;
    const next = starts[line + 1];
    return { from, to: next === undefined ? text.length : next - 1 };
  };
  return header.problems.map((message, i) => ({
    ...lineRange(header.problemLines[i] ?? 0),
    severity: 'error',
    message,
  }));
}
