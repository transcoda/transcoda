// A worker holds no database, routes, plugins or UI (docs/workers.md): the code worker/ runs,
// followed import by import (type imports are erased), stays out of those folders.
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FORBIDDEN = [
  'db/',
  'http/',
  'rpc/',
  'mcp/',
  'plugins/',
  'plugin-host/',
  'script-host/',
  'app/',
  'engine/pipeline/',
  'engine/queue/',
  'engine/remote/hub.ts',
];
/**
 * The setting keys and defaults the ffmpeg probe reads (capabilities/devices.ts): plain values and
 * helpers that take a database they are given; the worker gives none.
 */
const ALLOWED = ['db/repos/settings.ts'];

const VALUE_IMPORT = /^(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.{1,2}\/[^']+\.ts)'/gms;

/** Every source file reached from `entry` through relative value imports. */
function reached(entry: string): Set<string> {
  const seen = new Set<string>();
  const todo = [entry];
  while (todo.length > 0) {
    const file = todo.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(VALUE_IMPORT)) {
      todo.push(join(dirname(file), m[1] as string));
    }
  }
  return seen;
}

describe('the worker', () => {
  it('imports nothing from the database, routes, plugins or the job pipeline', () => {
    const files = [...reached(join(SRC, 'worker', 'main.ts'))].map((f) => relative(SRC, f));
    expect(files).toContain('worker/worker.ts');
    expect(files).toContain('engine/remote/protocol.ts');
    const bad = files.filter((f) => FORBIDDEN.some((p) => f.startsWith(p)) && !ALLOWED.includes(f));
    expect(bad).toEqual([]);
  });
});
