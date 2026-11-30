// `plugins.discover` end to end: a real plugin installed from a catalog, its stored manifest's
// description, and a network made of data (no test probes a real one).
import { describe, expect, it } from 'vitest';
import { asSession, bearer, createToken, login, send } from '../../app/testing/http.ts';
import { fakeNetwork } from '../../plugins/discovery/testing.ts';
import {
  install,
  manifestOf,
  serve,
  setup,
  useTestCatalog,
} from '../../plugins/service/testing.ts';

useTestCatalog();

const finder = {
  '/status': { body: { product: 'Finder', version: '2.4.1' } },
  '/about': { body: { name: 'Attic', apiKey: 'f0e1d2c3b4a5968778695a4b3c2d1e0f' } },
};

async function app(delayMs = 0) {
  const net = fakeNetwork({
    names: { finder: [{ address: '172.18.0.9', family: 4 }] },
    services: { '172.18.0.9:7000': finder },
    ...(delayMs ? { delayMs } : {}),
  });
  await serve('finder');
  await serve('secrets');
  const t = setup({ plugins: { discovery: net } });
  await t.deps.plugins.start();
  expect(await install(t, 'finder')).toMatchObject({ ok: true });
  expect(await install(t, 'secrets')).toMatchObject({ ok: true });
  const s = await login(t);
  return { t, s, net };
}

describe('plugins.discover', () => {
  it('the stored manifest carries the description, and the detail names the setting a find fills', async () => {
    const m = await manifestOf('finder');
    expect(m.discovery).toMatchObject({ setting: 'url', hostnames: ['finder'], ports: [7000] });
    const { t } = await app();
    expect(t.deps.plugins.get('finder')?.integration?.discovery).toEqual({ setting: 'url' });
    expect(t.deps.plugins.get('secrets')?.integration?.discovery).toBeUndefined();
  });

  it('a session finds the service, with only the url, product, name, version and how', async () => {
    const { t, s } = await app();
    const res = await send(t, 'POST', '/plugins/finder/discover', {
      body: {},
      headers: asSession(s, true),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(JSON.parse(raw)).toEqual({
      found: [
        {
          url: 'http://finder:7000',
          product: 'Finder',
          name: 'Attic',
          version: '2.4.1',
          via: 'name',
        },
      ],
      looked: {
        names: ['finder'],
        gateway: null,
        broadcast: false,
        networks: [],
        ports: [7000],
        bridge: false,
      },
      stoppedEarly: false,
    });
    expect(raw).not.toContain('f0e1d2c3b4a5968778695a4b3c2d1e0f');
  });

  it('an API token is refused whatever its scopes, and so is a session without the CSRF header', async () => {
    const { t, s, net } = await app();
    const { token } = await createToken(t, s, {
      name: 'all',
      scopes: ['read', 'plan', 'jobs:create', 'jobs:manage', 'workflows:write'],
    });
    const byToken = await send(t, 'POST', '/plugins/finder/discover', {
      body: {},
      headers: bearer(token),
    });
    expect(byToken.status).toBe(403);
    expect(await byToken.json()).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Plugin management is a UI action',
    });
    const noCsrf = await send(t, 'POST', '/plugins/finder/discover', {
      body: {},
      headers: { ...asSession(s, false), origin: 'http://localhost:8080' },
    });
    expect(noCsrf.status).toBe(403);
    expect(net.resolved).toEqual([]);
  });

  it('refuses any input but the plugin and the network flag: a caller cannot name a target', async () => {
    const { t, s, net } = await app();
    for (const extra of [
      { host: '10.0.0.1' },
      { port: 22 },
      { subnet: '10.0.0.0/8' },
      { path: '/x' },
    ]) {
      const res = await send(t, 'POST', '/plugins/finder/discover', {
        body: extra,
        headers: asSession(s, true),
      });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(net.resolved).toEqual([]);
  });

  it('is 404 for a plugin without a description and for one not installed', async () => {
    const { t, s } = await app();
    for (const name of ['secrets', 'nothere']) {
      const res = await send(t, 'POST', `/plugins/${name}/discover`, {
        body: {},
        headers: asSession(s, true),
      });
      expect(res.status, name).toBe(404);
    }
  });

  it('a second search while one runs is 429', async () => {
    const { t, s } = await app(50);
    const first = send(t, 'POST', '/plugins/finder/discover', {
      body: { network: true },
      headers: asSession(s, true),
    });
    await new Promise((r) => setTimeout(r, 10));
    const second = await send(t, 'POST', '/plugins/finder/discover', {
      body: {},
      headers: asSession(s, true),
    });
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({
      code: 'RATE_LIMITED',
      data: { retryAfterSeconds: expect.any(Number) },
    });
    expect((await first).status).toBe(200);
  });

  it('an install whose catalog entry describes another discovery is refused', async () => {
    const m = await manifestOf('finder');
    await serve('finder', '0.1.0', {
      indexDiscovery: {
        ...(m.discovery ?? { setting: 'url', ports: [1], probes: [] }),
        ports: [22],
      },
    });
    const t = setup();
    await t.deps.plugins.start();
    expect(await install(t, 'finder')).toEqual({
      ok: false,
      reason: 'the manifest describes another discovery than the catalog entry',
    });
  });
});
