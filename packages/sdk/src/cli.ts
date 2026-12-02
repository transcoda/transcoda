#!/usr/bin/env node
// `npx @transcoda/sdk <command>`: the SDK's command line (`create`, `dev`, `lint`). Plugin authors
// run it; Transcoda never does.
import { CreateError, createPlugin } from './create.ts';
import { TEMPLATE_TEXT, TEMPLATES } from './create-templates.ts';
import { runDev } from './dev.ts';
import { runLint } from './lint.ts';

const USAGE = `Usage:
  transcoda-plugin create <name> [--template <template>] [--dir <folder>]
  transcoda-plugin dev [--to <folder>] [--server <url> --token <token>] [--no-build]
  transcoda-plugin lint [<bundle.js> | <project folder>]

create: a new plugin project. <name> is the plugin's name (lowercase letters, digits and dashes);
every node type starts with it. The project goes to ./<name> unless --dir says otherwise; the
folder must be empty. Templates:
${TEMPLATES.map((t) => `  ${t.padEnd(13)} ${TEMPLATE_TEXT[t]}`).join('\n')}

dev: run in the project. Rebuilds on every save and puts each new bundle into the developer-mode
folder (--to, default TRANSCODA_PLUGIN_DEV_DIR), where Transcoda reloads it. With --server and
--token (default TRANSCODA_URL and TRANSCODA_TOKEN; the token needs the read scope) it says whether
Transcoda loaded the bundle, or why not. --no-build only watches dist/.

lint: checks the built bundle (default: the project's dist/*.js) the way Transcoda and the plugin
review will. One line per problem; exits 1 when there is one.`;

/** Splits `--flag value` pairs from the rest; null and a message when a flag is unknown or bare. */
function parse(
  args: string[],
  valued: readonly string[],
  bare: readonly string[] = [],
): { flags: Record<string, string>; rest: string[] } | string {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (valued.includes(arg)) {
      const value = args[++i];
      if (value === undefined) return `${arg} needs a value`;
      flags[arg] = value;
    } else if (bare.includes(arg)) {
      flags[arg] = 'true';
    } else if (arg.startsWith('-')) {
      return `unexpected argument "${arg}"\n\n${USAGE}`;
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

async function create(args: string[], out: (l: string) => void, err: (l: string) => void) {
  const parsed = parse(args, ['--template', '--dir']);
  if (typeof parsed === 'string') return fail(err, parsed);
  const [name, extra] = parsed.rest;
  if (extra !== undefined) return fail(err, `unexpected argument "${extra}"\n\n${USAGE}`);
  if (name === undefined) return fail(err, `create needs a plugin name\n\n${USAGE}`);
  const template = parsed.flags['--template'] ?? 'notify';
  try {
    const made = await createPlugin({ name, template, dir: parsed.flags['--dir'] });
    out(`Created ${name} (${template}) in ${made.dir}:`);
    for (const f of made.files) out(`  ${f}`);
    out('\nNext: npm install, npm test, npm run dev. README.md says how to try it in Transcoda.');
    return 0;
  } catch (e) {
    if (e instanceof CreateError) return fail(err, e.message);
    throw e;
  }
}

function fail(err: (l: string) => void, message: string): number {
  err(message);
  return 1;
}

/** Runs one command; the exit code. */
async function main(
  argv: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined || command === '--help' || command === '-h') {
    out(USAGE);
    return command === undefined ? 1 : 0;
  }
  if (command === 'create') return create(rest, out, err);
  if (command === 'lint') {
    const parsed = parse(rest, []);
    if (typeof parsed === 'string') return fail(err, parsed);
    if (parsed.rest.length > 1) return fail(err, `lint takes one path\n\n${USAGE}`);
    return runLint(parsed.rest[0] ?? '.', out, err);
  }
  if (command === 'dev') {
    const parsed = parse(rest, ['--to', '--server', '--token'], ['--no-build']);
    if (typeof parsed === 'string') return fail(err, parsed);
    if (parsed.rest.length > 0)
      return fail(err, `unexpected argument "${parsed.rest[0]}"\n\n${USAGE}`);
    const env = process.env;
    return runDev({
      project: process.cwd(),
      folder: parsed.flags['--to'] ?? env.TRANSCODA_PLUGIN_DEV_DIR,
      server: parsed.flags['--server'] ?? env.TRANSCODA_URL,
      token: parsed.flags['--token'] ?? env.TRANSCODA_TOKEN,
      build: parsed.flags['--no-build'] === undefined,
      out,
      err,
    });
  }
  return fail(err, `unknown command "${command}"\n\n${USAGE}`);
}

if (import.meta.main) {
  process.exitCode = await main(
    process.argv.slice(2),
    (l) => process.stdout.write(`${l}\n`),
    (l) => process.stderr.write(`${l}\n`),
  );
}
