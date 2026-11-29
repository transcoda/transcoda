// Prints the core node catalogue for the web test fixture:
//   pnpm --filter @transcoda/server dump-nodes > apps/web/src/testing/fixtures/nodes.json
// then re-add the hand-written `test:unavailable` entry (see apps/web/src/testing/fixtures/catalog.ts).
//
// With --site, writes the same catalogue as the website's own copy (the site is production code,
// which never imports a test fixture):
//   pnpm --filter @transcoda/server dump-nodes --site
import { writeFileSync } from 'node:fs';
import { fixtureNodes } from '../src/nodes/web-fixture.ts';

const json = `${JSON.stringify({ nodes: fixtureNodes() }, null, 2)}\n`;
if (process.argv.includes('--site')) {
  writeFileSync(new URL('../../web/src/site/nodes.json', import.meta.url), json);
} else {
  process.stdout.write(json);
}
