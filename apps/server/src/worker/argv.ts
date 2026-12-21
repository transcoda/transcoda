// The argv a worker runs (docs/workers.md, "What a worker runs"): the server's encode argv with
// its file placeholders swapped for files in the lease's scratch folder, and nothing else changed
// but `-protocol_whitelist file` before each input. An argv that names a file any other way, or
// asks ffmpeg to read or write one through an option, is refused: the worker reads and writes
// only its scratch folder, whatever its server sends.

const INPUT = /^\{input:(0|[1-9][0-9]{0,3})\}$/;
const OUTPUT = '{output}';

/** Options that read or write a file of their own: never run on a worker. */
const FILE_OPTIONS = new Set([
  '-attach',
  '-dump_attachment',
  '-filter_script',
  '-filter_complex_script',
  '-fpre',
  '-pre',
  '-apre',
  '-vpre',
  '-spre',
  '-passlogfile',
  '-report',
  '-sdp_file',
  '-vstats_file',
  '-vstats',
  '-stats_enc_pre',
  '-stats_enc_post',
  '-stats_mux_pre',
]);

export class ArgvRefused extends Error {}

/**
 * The argv to run, or throws ArgvRefused: `{output}` exactly once and last; every `-i` followed
 * by an input placeholder with a file, and no placeholder anywhere else; `-progress` only to
 * stdout; no option from FILE_OPTIONS (nor its `-/name` file form).
 */
export function workerArgv(
  args: readonly string[],
  inputs: readonly string[],
  output: string,
): string[] {
  if (args.at(-1) !== OUTPUT || args.indexOf(OUTPUT) !== args.length - 1) {
    throw new ArgvRefused('the output must be the last argument, once');
  }
  const out: string[] = [];
  for (let i = 0; i < args.length - 1; i++) {
    const a = args[i] as string;
    if (a.startsWith('-/')) throw new ArgvRefused(`${a.slice(0, 40)} reads a file`);
    if (FILE_OPTIONS.has(a.split(':')[0] as string)) {
      throw new ArgvRefused(`${a.slice(0, 40)} reads or writes a file`);
    }
    if (a === '-progress' && args[i + 1] !== 'pipe:1') {
      throw new ArgvRefused('-progress must go to pipe:1');
    }
    if (a === '-i') {
      const m = INPUT.exec(args[i + 1] ?? '');
      const file = m ? inputs[Number(m[1])] : undefined;
      if (file === undefined) throw new ArgvRefused('every -i must name a downloaded input');
      out.push('-protocol_whitelist', 'file', '-i', file);
      i += 1;
      continue;
    }
    if (INPUT.test(a) || a.includes('{input:') || a.includes(OUTPUT)) {
      throw new ArgvRefused('a file placeholder may only follow -i, or be the output');
    }
    out.push(a);
  }
  out.push(output);
  return out;
}
