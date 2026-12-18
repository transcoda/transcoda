// Type only: the shape itself lives in the code editor's chunk (`@transcoda/shared/script-facts`).
import type { ScriptFactNode } from '@transcoda/shared/script-facts';

/** One line of the facts reference: where a field is, its type and what it holds. */
export interface ScriptFactRow {
  path: string;
  type: string;
  about: string;
}

/** A block of the reference: the facts themselves, then each kind of array element once. */
export interface ScriptFactGroup {
  name: string;
  about: string;
  rows: ScriptFactRow[];
}

/**
 * The facts reference the code overlay lists, walked from the facts shape (SCRIPT_FACTS_SHAPE), so
 * it names every field the server's facts have. Objects are listed field by field under their
 * path (`facts.file.path`); an array of objects (`Stream[]`, `Step[]`) is one row, and its
 * element's fields are a group of their own, once per element type however many arrays hold it.
 */
export function scriptFactGroups(shape: ScriptFactNode, root = 'facts'): ScriptFactGroup[] {
  const elements = new Map<string, ScriptFactGroup>();
  const walk = (node: ScriptFactNode, path: string, rows: ScriptFactRow[]) => {
    for (const [key, field] of Object.entries(node.fields ?? {})) {
      const at = `${path}.${key}`;
      rows.push({ path: at, type: field.type, about: field.about });
      if (field.fields !== undefined) walk(field, at, rows);
      const item = field.items;
      if (item?.fields !== undefined && !elements.has(item.type)) {
        const group: ScriptFactGroup = { name: item.type, about: item.about, rows: [] };
        elements.set(item.type, group);
        walk(item, '', group.rows);
      }
    }
  };
  const facts: ScriptFactGroup = { name: root, about: shape.about, rows: [] };
  walk(shape, root, facts.rows);
  return [facts, ...elements.values()];
}
