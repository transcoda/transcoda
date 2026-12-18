import { describe, expect, it } from 'vitest';
import { stylesCss } from './testing/css-source.ts';

const css = stylesCss;

/** The declarations of the first `selector { … }` in any `@media (…)` block that starts with `media`. */
function inMedia(media: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let from = 0;
  for (;;) {
    const start = css.indexOf(`@media (${media}) {`, from);
    if (start < 0) return '';
    let depth = 0;
    let end = start;
    for (let i = css.indexOf('{', start); i < css.length; i++) {
      if (css[i] === '{') depth++;
      if (css[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    const found = css.slice(start, end).match(new RegExp(`${esc}\\s*\\{([^}]*)\\}`))?.[1];
    if (found !== undefined) return found;
    from = end;
  }
}

describe('editor layout CSS', () => {
  it('the mid-width columns apply at 1280 px too (max-width: 1280px, not 1279px)', () => {
    expect(css).not.toMatch(/@media \(max-width: 1279px\) \{\s*\.editor-body/);
    expect(inMedia('max-width: 1280px', '.editor-body')).toMatch(/grid-template-columns:/);
  });

  it('below 1024 px the canvas has the whole width; the palette is hidden and the inspector is a bottom sheet', () => {
    expect(inMedia('max-width: 1023px', '.editor-body')).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\)/,
    );
    expect(inMedia('max-width: 1023px', '.editor-body > .palette')).toMatch(/display:\s*none/);
    const sheet = inMedia('max-width: 1023px', '.inspector-col.is-sheet');
    expect(sheet).toMatch(/position:\s*absolute/);
    expect(sheet).toMatch(/bottom:\s*0/);
  });

  it('the bottom sheet scrolls as one: the inspector keeps its full height above the issues (#517)', () => {
    // The sheet is a capped flex column; a shrinkable inspector (flex: 1 1 auto, min-height: 0)
    // was squeezed to a sliver and its header drew over the issues list.
    expect(inMedia('max-width: 1023px', '.sheet-scroll')).toMatch(/overflow-y:\s*auto/);
    expect(inMedia('max-width: 1023px', '.sheet-scroll > .inspector')).toMatch(/flex:\s*none/);
    expect(inMedia('max-width: 1023px', '.sheet-scroll .inspector-body')).toMatch(
      /overflow-y:\s*visible/,
    );
  });

  it('the sheet scrolls below its Close row, never under it (#522)', () => {
    // A sticky Close row on the scrolling sheet hid the label of whatever field scrolled beneath it.
    const sheet = inMedia('max-width: 1023px', '.inspector-col.is-sheet');
    expect(sheet).not.toMatch(/overflow(-y)?:\s*(auto|scroll)/);
    expect(inMedia('max-width: 1023px', '.inspector-col.is-sheet > .sheet-head')).not.toMatch(
      /position:\s*sticky/,
    );
    expect(inMedia('max-width: 1023px', '.sheet-scroll')).toMatch(/min-height:\s*0/);
  });

  it('the Versions panel stays inside a phone-width screen', () => {
    expect(css.match(/\.versions-panel\s*\{([^}]*)\}/)?.[1] ?? '').toMatch(/max-width:/);
  });
});
