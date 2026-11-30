// DESIGN.md › Layout: the Run page's outcome tiles wrap into rows instead of squeezing (#415).
import { describe, expect, it } from 'vitest';
import { rulesFor, stylesCss } from './testing/css-source.ts';

const decls = (selector: string) => rulesFor(stylesCss, selector).join('\n');

describe('Run page outcome tiles (#415)', () => {
  it('are a grid of columns that wraps, never one row squeezed to fit', () => {
    const stats = decls('.run-stats');
    expect(stats).toMatch(/display:\s*grid/);
    // auto-fill with a floor: a column never gets narrower than a label's longest word.
    expect(stats).toMatch(/grid-template-columns:\s*repeat\(auto-fill, minmax\(144px, 1fr\)\)/);
    expect(stats).toMatch(/grid-template-columns:\s*repeat\(auto-fill, minmax\(104px, 1fr\)\)/);
    expect(stats).not.toMatch(/flex/);
    expect(decls('.run-stats .stat-tile')).not.toMatch(/flex/);
  });

  it('on a phone the Saved tile spans the row and the figures line up', () => {
    expect(decls('.run-stats .stat-tile.is-saved')).toMatch(/grid-column:\s*1 \/ -1/);
    expect(decls('.run-stats .stat-tile:not(.is-saved) .stat-value')).toMatch(/margin-top:\s*auto/);
  });
});
