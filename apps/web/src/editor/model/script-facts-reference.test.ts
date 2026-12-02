import { SCRIPT_FACTS_SHAPE } from '@transcoda/shared/script-facts';
import { describe, expect, it } from 'vitest';
import { scriptFactGroups } from './script-facts-reference.ts';

describe('scriptFactGroups', () => {
  const groups = scriptFactGroups(SCRIPT_FACTS_SHAPE);
  const paths = (name: string) => groups.find((g) => g.name === name)?.rows.map((r) => r.path);

  it('lists the facts field by field, objects under their path', () => {
    expect(groups[0]?.name).toBe('facts');
    expect(paths('facts')).toEqual(
      expect.arrayContaining([
        'facts.version',
        'facts.file',
        'facts.file.sizeBytes',
        'facts.library.name',
        'facts.audio',
        'facts.steps',
        'facts.now',
      ]),
    );
    const audio = groups[0]?.rows.find((r) => r.path === 'facts.audio');
    expect(audio).toEqual({ path: 'facts.audio', type: 'Stream[]', about: 'Audio streams' });
  });

  it('gives each kind of array element one group of its own', () => {
    expect(groups.map((g) => g.name)).toEqual(['facts', 'Stream', 'Step']);
    expect(paths('Stream')).toEqual(expect.arrayContaining(['.codec', '.language', '.hdr']));
    expect(paths('Step')).toEqual(['.node', '.title', '.output', '.values']);
  });

  it('names every field of the shape', () => {
    const count = (n: typeof SCRIPT_FACTS_SHAPE): number =>
      Object.values(n.fields ?? {}).reduce((sum, f) => sum + 1 + count(f), 0);
    const stream = SCRIPT_FACTS_SHAPE.fields?.audio?.items;
    const step = SCRIPT_FACTS_SHAPE.fields?.steps?.items;
    if (!stream || !step) throw new Error('the shape has no Stream or Step');
    expect(groups[0]?.rows).toHaveLength(count(SCRIPT_FACTS_SHAPE));
    expect(groups[1]?.rows).toHaveLength(count(stream));
    expect(groups[2]?.rows).toHaveLength(count(step));
  });
});
