import { defineIntegration, definePlugin, secret, url } from '@transcoda/sdk';
import { z } from 'zod';

// An integration Auto-discover can find: a service that answers `/status` with its product.
const integration = defineIntegration({
  id: 'finder',
  title: 'Finder',
  settings: z.object({ url: url().describe('Finder URL'), apiKey: secret() }),
  allowedOrigins: ['$settings.url'],
  discovery: {
    setting: 'url',
    hostnames: ['finder'],
    ports: [7000],
    probes: [
      { path: '/status', json: [{ field: 'product', equals: 'Finder' }] },
      { path: '/about', read: true },
    ],
    version: { probe: 0, field: 'version' },
    name: { probe: 1, field: 'name' },
  },
  async test() {
    return { ok: true, message: 'fine' };
  },
});

export default definePlugin({
  name: 'finder',
  version: '0.1.0',
  sdk: '^1',
  integration,
  nodes: [],
});
