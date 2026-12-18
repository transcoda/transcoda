import { defineIntegration, defineNode, definePlugin, secretUrl } from '@transcoda/sdk';
import { z } from 'zod';

const integration = defineIntegration({
  id: 'hooklog',
  title: 'Hook log',
  settings: z.object({ webhook: secretUrl() }),
  allowedOrigins: [],
  async test() {
    return { ok: true, message: 'ok' };
  },
});

const decoded = (text: string) => decodeURIComponent(text.replaceAll('+', ' '));

/**
 * Takes its secret webhook url apart and logs each credential-bearing part on its own, never the
 * whole url: the last path segment, the last two, the first query value and its `name=value`
 * pair, each as written and percent-decoded. The reason is the last segment again.
 */
const parts = defineNode({
  type: 'hooklog:parts',
  version: 1,
  kind: 'data',
  title: 'Parts',
  description: 'Logs the parts of the secret webhook url one by one.',
  icon: 'drop',
  inputs: [],
  outputs: [{ id: 'value', label: 'Value', type: 'data:parts' }],
  settings: z.object({}),
  async data(ctx) {
    const url = new URL(String(ctx.plugin.settings.webhook));
    const segments = url.pathname.split('/');
    const last = segments.at(-1) ?? '';
    const lastTwo = segments.slice(-2).join('/');
    const pair = url.search.slice(1).split('&')[0] ?? '';
    const value = pair.slice(pair.indexOf('=') + 1);
    const logged: [string, string][] = [
      ['segment', last],
      ['segment decoded', decoded(last)],
      ['suffix', lastTwo],
      ['suffix decoded', decoded(lastTwo)],
      ['query value', value],
      ['query value decoded', decoded(value)],
      ['pair', pair],
      ['pair decoded', decoded(pair)],
    ];
    for (const [name, text] of logged) await ctx.plugin.log('info', `${name}: ${text}`);
    return { value: logged.length, reason: `posted to ${last}` };
  },
});

export default definePlugin({
  name: 'hooklog',
  version: '0.1.0',
  sdk: '^1',
  integration,
  nodes: [parts],
});
