// The encode's argv names its files by placeholder: `{input:N}` for each file ffmpeg reads (the
// source is 0, then the extra inputs, the Dolby Vision streams and the mkv covers, in argv order)
// and `{output}` for the file it writes. The render emits them; the process that runs ffmpeg
// resolves them to its own paths just before the spawn.

/** The files an encode argv names, by placeholder: `inputs[N]` is `{input:N}`. */
export interface EncodeFiles {
  inputs: readonly string[];
  output: string;
}

/** An argv with file placeholders, and the local files they stand for. */
export interface RenderedArgs {
  args: string[];
  files: EncodeFiles;
}

export const OUTPUT_PLACEHOLDER = '{output}';

const PLACEHOLDER = /^\{(?:input:(0|[1-9][0-9]*)|output)\}$/;

export function inputPlaceholder(n: number): string {
  return `{input:${n}}`;
}

/** Is this whole argument a file placeholder? Only whole arguments are ever resolved. */
export function isPlaceholder(arg: string): boolean {
  return PLACEHOLDER.test(arg);
}

/**
 * The argv with every placeholder replaced by its file. Throws for a placeholder with no file;
 * any other argument is kept as it is.
 */
export function resolveArgs(args: readonly string[], files: EncodeFiles): string[] {
  return args.map((a) => {
    const m = PLACEHOLDER.exec(a);
    if (m === null) return a;
    if (m[1] === undefined) return files.output;
    const file = files.inputs[Number(m[1])];
    if (file === undefined) throw new Error(`no file for the placeholder ${a}`);
    return file;
  });
}
