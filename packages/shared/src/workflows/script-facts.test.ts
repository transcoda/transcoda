import { describe, expect, it } from 'vitest';
import { SCRIPT_FACT_FIELDS } from './script.ts';
import { SCRIPT_FACTS_SHAPE, scriptFactAt } from './script-facts.ts';

describe('SCRIPT_FACTS_SHAPE', () => {
  it('walks fields and array elements', () => {
    expect(scriptFactAt(['file', 'sizeBytes'])?.type).toBe('number');
    expect(scriptFactAt(['audio', 0, 'language'])?.type).toBe('string | null');
    expect(scriptFactAt(['steps', 2, 'values'])?.type).toBe('object');
    expect(scriptFactAt([])).toBe(SCRIPT_FACTS_SHAPE);
  });

  it('reaches nothing past a leaf, an unknown name or an inherited one', () => {
    expect(scriptFactAt(['file', 'sizeBytes', 'x'])).toBeNull();
    expect(scriptFactAt(['nope'])).toBeNull();
    expect(scriptFactAt(['file', 0])).toBeNull();
    expect(scriptFactAt(['toString'])).toBeNull();
  });

  it('describes every field the inspector reference lists', () => {
    for (const f of SCRIPT_FACT_FIELDS) {
      if (!f.path.startsWith('facts.')) continue;
      const path = f.path.split('.').slice(1);
      expect(scriptFactAt(path), f.path).not.toBeNull();
    }
  });
});
