// An integration's `discovery` (SDK 1.7.0): checked at define time, carried by the manifest as
// data, and judged by the same matcher Transcoda runs.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  type AnyIntegration,
  defineIntegration,
  definePlugin,
  type IntegrationDiscovery,
  pluginManifest,
  secret,
  url,
} from './index.ts';
import { runDiscoveryMatch } from './testing.ts';

const discovery: IntegrationDiscovery = {
  setting: 'url',
  hostnames: ['svc'],
  ports: [8989],
  probes: [
    { path: '/ping', json: [{ field: 'status', equals: 'OK' }] },
    { path: '/login', bodyIncludes: '<title>Login - Service</title>' },
    { path: '/Content/manifest.json', read: true },
  ],
  name: { probe: 2, field: 'name' },
};

function integration(over: Partial<AnyIntegration> = {}): AnyIntegration {
  return {
    id: 'svc',
    title: 'Service',
    settings: z.object({ url: url(), other: z.string().optional(), apiKey: secret() }),
    allowedOrigins: ['$settings.url'],
    async test() {
      return { ok: true, message: 'fine' };
    },
    discovery,
    ...over,
  };
}

const plugin = (i: AnyIntegration) => ({
  name: 'example',
  version: '1.0.0',
  sdk: '^1',
  nodes: [],
  integration: i,
});

describe('integration discovery', () => {
  it('defineIntegration and definePlugin take a valid description', () => {
    expect(() => defineIntegration(integration())).not.toThrow();
    expect(() => definePlugin(plugin(integration()))).not.toThrow();
  });

  it('refuses a description outside the bounds, naming the field', () => {
    const tooMany = { ...discovery, ports: [1, 2, 3, 4] };
    expect(() => defineIntegration(integration({ discovery: tooMany }))).toThrow(
      /discovery: ports/,
    );
    const free = { ...discovery, broadcast: 'hello' } as unknown as IntegrationDiscovery;
    expect(() => definePlugin(plugin(integration({ discovery: free })))).toThrow(/broadcast/);
  });

  it('refuses a setting that is not an allowed origin or not a url setting', () => {
    expect(() =>
      defineIntegration(integration({ discovery: { ...discovery, setting: 'missing' } })),
    ).toThrow(/allowedOrigins/);
    expect(() =>
      defineIntegration(
        integration({
          allowedOrigins: ['$settings.url', '$settings.other'],
          discovery: { ...discovery, setting: 'other' },
        }),
      ),
    ).toThrow(/url\(\) setting/);
  });

  it('pluginManifest carries the checked description, and nothing without one', () => {
    const extra = { ...discovery, extra: 'dropped' } as IntegrationDiscovery;
    expect(pluginManifest(plugin(integration({ discovery: extra }))).discovery).toEqual(discovery);
    const without = pluginManifest(plugin(integration({ discovery: undefined })));
    expect('discovery' in without).toBe(false);
  });

  it('runDiscoveryMatch judges recorded answers with the matcher core runs', () => {
    const answers = {
      '/ping': { body: { status: 'OK' } },
      '/login': { body: '<html><title>Login - Service</title></html>' },
      '/Content/manifest.json': {
        body: { name: 'Upstairs', apiKey: 'f0e1d2c3b4a5968778695a4b3c2d1e0f' },
      },
    };
    expect(runDiscoveryMatch(discovery, answers)).toEqual({
      match: true,
      version: null,
      name: 'Upstairs',
    });
    expect(
      runDiscoveryMatch(discovery, { ...answers, '/ping': { status: 401, body: '' } }),
    ).toEqual({
      match: false,
      version: null,
      name: null,
    });
    const keyAsName = { ...discovery, name: { probe: 2, field: 'apiKey' } };
    expect(runDiscoveryMatch(keyAsName, answers).name).toBeNull();
  });
});
