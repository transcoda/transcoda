// Whatever the network says, discovery connects only to RFC 1918 IPv4 addresses, suggests only
// what the fetch proxy would let a private origin reach, and shows only well-formed versions.
import { DISCOVERY_VERSION_PATTERN, type PluginDiscovery } from '@transcoda/shared';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addressVerdict, classifyAddress, isPrivateHost } from '../network/address-policy.ts';
import { runDiscovery } from './run.ts';
import { discoverable } from './targets.ts';
import { fakeNetwork, iface, routeTable } from './testing.ts';

const spec: PluginDiscovery = {
  setting: 'url',
  hostnames: ['svc', 'other'],
  ports: [8096],
  probes: [{ path: '/info', json: [{ field: 'product', equals: 'Svc' }] }],
  version: { probe: 0, field: 'version' },
  name: { probe: 0, field: 'name' },
  broadcast: 'jellyfin',
};

const ipv4 = fc.ipV4();
const anyIp = fc.oneof(
  ipv4,
  fc.ipV6(),
  fc.constantFrom('127.0.0.1', '169.254.169.254', '100.64.1.1'),
);

describe('discovery (properties)', () => {
  it('every request goes to a discoverable address, and every suggestion passes the fetch policy', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(ipv4, { minLength: 1, maxLength: 3 }),
        ipv4,
        fc.array(anyIp, { maxLength: 3 }),
        fc.array(fc.record({ from: anyIp, to: anyIp, port: fc.integer({ min: 1, max: 65_535 }) }), {
          maxLength: 4,
        }),
        fc.string({ maxLength: 40 }),
        fc.string({ maxLength: 80 }),
        async (own, gateway, answers, replies, version, name) => {
          const net = fakeNetwork({
            interfaces: { eth0: own.map((a) => iface(a)) },
            route: routeTable(gateway),
            names: {
              svc: answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
            },
            replies: replies.map((r) => ({
              from: r.from,
              text: JSON.stringify({
                Address: `http://${r.to.includes(':') ? `[${r.to}]` : r.to}:${r.port}`,
              }),
            })),
          });
          // Every address answers as the product, whatever it is.
          const get = net.get;
          net.get = async (target, path, signal) => {
            await get(target, path, signal);
            return { status: 200, body: JSON.stringify({ product: 'Svc', version, name }) };
          };
          const result = await runDiscovery(spec, { product: 'Svc', network: true }, net);
          for (const { target } of net.calls) {
            expect(discoverable(target.address)).toBe(true);
            expect(addressVerdict(classifyAddress(target.address), true)).toBeNull();
          }
          for (const f of result.found) {
            const host = new URL(f.url).hostname;
            expect(isPrivateHost(host)).toBe(true);
            expect(host.includes('.') ? discoverable(host) : host === 'svc').toBe(true);
            if (f.version !== null) expect(DISCOVERY_VERSION_PATTERN.test(f.version)).toBe(true);
            if (f.name !== null) expect(f.name.length).toBeLessThanOrEqual(64);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
