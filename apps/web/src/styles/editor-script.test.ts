import { describe, expect, it } from 'vitest';
import { stylesCss } from './testing/css-source.ts';

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return stylesCss.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
}

describe('Script code editor CSS', () => {
  it('the completion list takes its own width, so CodeMirror can move it inside the window', () => {
    // Without it the fixed-position list shrank to the room between the cursor and the window's
    // edge before CodeMirror measured it, and stayed flush against that edge.
    expect(rule('.script-code .cm-tooltip-autocomplete')).toMatch(/width:\s*max-content/);
  });
});
