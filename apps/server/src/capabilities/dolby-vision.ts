// The startup probe of the tools Convert Dolby Vision runs: dovi_tool, which rewrites the Dolby
// Vision metadata, and mkvmerge, which puts the converted stream back into a file
// (docs/dev/engine.md, "Dolby Vision profile conversion"). The image bundles both; a local server
// without them shows the node as unavailable. A missing tool never stops the server.
import type { DolbyVisionCapability } from '@transcoda/contract';
import { defaultExec, type Exec } from './ffmpeg.ts';

/** `dovi_tool 2.3.4` → `2.3.4`. Throws when the output is not dovi_tool's. */
export function parseDoviToolVersion(stdout: string): string {
  const m = /^dovi_tool (\S+)/m.exec(stdout);
  if (!m?.[1]) throw new Error('unrecognized dovi_tool --version output');
  return m[1];
}

/** `mkvmerge v74.0.0 ('You Oughta Know') 64-bit` → `74.0.0`. Throws when it is not mkvmerge's. */
export function parseMkvmergeVersion(stdout: string): string {
  const m = /^mkvmerge v(\S+)/m.exec(stdout);
  if (!m?.[1]) throw new Error('unrecognized mkvmerge --version output');
  return m[1];
}

/** A short reason: a missing binary by name, else the error's first line. */
function reason(tool: string, path: string, err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  if (code === 'ENOENT' || (typeof stderr === 'string' && /No such file/.test(stderr))) {
    return `${tool} not found at ${path}`;
  }
  const text = err instanceof Error ? err.message : String(err);
  return `${tool}: ${text.split('\n')[0] ?? text}`;
}

/**
 * Asks dovi_tool and mkvmerge for their versions. Never throws: a tool that is missing or answers
 * with something else becomes `available: false` with the reason.
 */
export async function probeDolbyVisionTools(
  paths: { doviTool: string; mkvmerge: string },
  exec: Exec = defaultExec,
): Promise<DolbyVisionCapability> {
  let doviTool: string;
  try {
    doviTool = parseDoviToolVersion((await exec(paths.doviTool, ['--version'])).stdout);
  } catch (e) {
    return { available: false, error: reason('dovi_tool', paths.doviTool, e) };
  }
  let mkvmerge: string;
  try {
    mkvmerge = parseMkvmergeVersion((await exec(paths.mkvmerge, ['--version'])).stdout);
  } catch (e) {
    return { available: false, error: reason('mkvmerge', paths.mkvmerge, e) };
  }
  return {
    available: true,
    doviTool: { path: paths.doviTool, version: doviTool },
    mkvmerge: { path: paths.mkvmerge, version: mkvmerge },
  };
}
