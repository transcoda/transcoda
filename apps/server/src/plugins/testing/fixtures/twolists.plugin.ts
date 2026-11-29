import { defineIntegration, definePlugin } from '@transcoda/sdk';
import { z } from 'zod';

const listed = ['$settings.url'];
let armed = false;
let reads = 0;

const integration = defineIntegration({
  id: 'twolists',
  title: 'Two lists',
  settings: z.object({ url: z.string().default('').describe('Server URL') }),
  allowedOrigins: listed,
  async test() {
    return { ok: true, message: 'ok' };
  },
});

// After setup, the host reads `allowedOrigins` first for the manifest's network list, then again
// for the ready message's integration, which gets one host more: the two lists differ.
Object.defineProperty(integration, 'allowedOrigins', {
  get() {
    if (!armed) return listed;
    reads += 1;
    return reads === 1 ? listed : [...listed, 'https://other.example.test'];
  },
});

/** A bundle whose integration asks for a host its manifest does not list. */
export default definePlugin({
  name: 'twolists',
  version: '0.1.0',
  sdk: '^1',
  integration,
  nodes: [],
  async setup() {
    armed = true;
  },
});
