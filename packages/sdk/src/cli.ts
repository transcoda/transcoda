#!/usr/bin/env node
// `npx @transcoda/sdk create <name> [--template notify|media-server|condition] [--dir <folder>]`:
// the SDK's command line. Plugin authors run it; Transcoda never does.
import { CreateError, createPlugin } from './create.ts';
import { TEMPLATE_TEXT, TEMPLATES } from './create-templates.ts';

const USAGE = `Usage: transcoda-plugin create <name> [--template <template>] [--dir <folder>]

Templates:
${TEMPLATES.map((t) => `  ${t.padEnd(13)} ${TEMPLATE_TEXT[t]}`).join('\n')}

<name> is the plugin's name (lowercase letters, digits and dashes); every node type starts with it.
The project goes to ./<name> unless --dir says otherwise; the folder must be empty.`;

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
  if (command !== 'create') {
    err(`unknown command "${command}"\n\n${USAGE}`);
    return 1;
  }
  let name: string | undefined;
  let template = 'notify';
  let dir: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string;
    if (arg === '--template' || arg === '--dir') {
      const value = rest[++i];
      if (value === undefined) {
        err(`${arg} needs a value`);
        return 1;
      }
      if (arg === '--template') template = value;
      else dir = value;
    } else if (name === undefined && !arg.startsWith('-')) {
      name = arg;
    } else {
      err(`unexpected argument "${arg}"\n\n${USAGE}`);
      return 1;
    }
  }
  if (name === undefined) {
    err(`create needs a plugin name\n\n${USAGE}`);
    return 1;
  }
  try {
    const made = await createPlugin({ name, template, dir });
    out(`Created ${name} (${template}) in ${made.dir}:`);
    for (const f of made.files) out(`  ${f}`);
    out('\nNext: npm install, npm test, npm run build. README.md says how to try it in Transcoda.');
    return 0;
  } catch (e) {
    if (e instanceof CreateError) {
      err(e.message);
      return 1;
    }
    throw e;
  }
}

if (import.meta.main) {
  process.exitCode = await main(
    process.argv.slice(2),
    (l) => process.stdout.write(`${l}\n`),
    (l) => process.stderr.write(`${l}\n`),
  );
}
