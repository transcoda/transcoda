// `create`: a new plugin project from a template, in a folder that does not exist yet or is empty.
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { PLUGIN_NAME_PATTERN, RESERVED_PLUGIN_NAMES } from '@transcoda/shared';
import { starterFiles, TEMPLATES, type Template } from './create-templates.ts';
import { SDK_VERSION } from './plugin.ts';

export class CreateError extends Error {}

/** Why `name` cannot be a plugin name, or null. */
export function nameProblem(name: string): string | null {
  if (!PLUGIN_NAME_PATTERN.test(name)) {
    return `"${name}" is not a plugin name: use lowercase letters, digits and dashes, starting with a letter`;
  }
  if ((RESERVED_PLUGIN_NAMES as readonly string[]).includes(name)) return `"${name}" is reserved`;
  return null;
}

/** Writes the project; returns the folder and the files written (relative, sorted). */
export async function createPlugin(opts: {
  name: string;
  template: string;
  /** Default: `./<name>`. */
  dir?: string | undefined;
  sdkVersion?: string | undefined;
}): Promise<{ dir: string; files: string[] }> {
  const problem = nameProblem(opts.name);
  if (problem !== null) throw new CreateError(problem);
  if (!(TEMPLATES as readonly string[]).includes(opts.template)) {
    throw new CreateError(
      `there is no template "${opts.template}"; choose one of ${TEMPLATES.join(', ')}`,
    );
  }
  const dir = resolve(opts.dir ?? opts.name);
  const existing = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  if (existing.length > 0) throw new CreateError(`${dir} is not empty`);
  const files = starterFiles(opts.name, opts.template as Template, opts.sdkVersion ?? SDK_VERSION);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text, { flag: 'wx' });
  }
  return { dir, files: Object.keys(files).sort() };
}
