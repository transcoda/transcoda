import type { IncomingMessage } from 'node:http';
import { beforeEach, describe, expect, it } from 'vitest';
import { secretToken, secretUrlToken } from '../../plugin-host/redact.ts';
import { input, origin, proxy, requests, setHandler, useTestServer } from './testing.ts';

useTestServer();

// A secret url (`secretUrl()`, SDK 1.12): the host sends `<origin>/<surl token>` for the url the
// plugin built, and the proxy puts the real url back after the origin check.
describe('FetchProxy secret urls', () => {
  // Long, distinctive segments, so the leak check cannot match other result text by chance.
  const TEAM = 'T0001-team-7c2e91d4';
  const BOT = 'B0002-bot-4f8d36a0';
  const TOKEN = 's3cr3t-Path-Token-5b19e7c4';
  const PATH = `/hooks/${TEAM}/${BOT}/${TOKEN}`;
  const OTHER = 'http://other.lan';
  let hook = '';
  const seen: Array<{ method: string; url: string; headers: IncomingMessage['headers'] }> = [];

  /** The url as the host's tokenizer hands it on, with `rest` after the secret url. */
  const tokenized = (rest = '', field = 'webhook') => {
    const t = secretUrlToken(field, hook);
    if (t === null) throw new Error('not a url');
    return `${t.url}${rest}`;
  };

  const withHook = (value = hook) => {
    const p = proxy();
    p.setPolicy({
      allowedOrigins: [origin, OTHER],
      allowInsecureTls: false,
      secretUrls: ['webhook'],
    });
    p.setSecrets({ webhook: value, apiKey: 'K3y-0123456789' });
    return p;
  };

  const expectNoSecret = (result: unknown) => {
    const text = JSON.stringify(result);
    for (const part of [TEAM, BOT, TOKEN]) expect(text).not.toContain(part);
  };

  beforeEach(() => {
    seen.length = 0;
    hook = `${origin}${PATH}`;
    setHandler((req, res) => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    });
  });

  it('puts the secret url back, followed by what the plugin added', async () => {
    const p = withHook();
    const result = await p.fetch(
      input(tokenized(`?wait=true&key=${secretToken('apiKey', 'url')}`), { method: 'POST' }),
    );
    expect(result).toMatchObject({ ok: true });
    expect(seen[0]).toMatchObject({ method: 'POST', url: `${PATH}?wait=true&key=K3y-0123456789` });
    expectNoSecret(result);
  });

  it('keeps the secret url query and appends to it', async () => {
    hook = `${origin}${PATH}?token=q-s3cret`;
    const p = withHook();
    await p.fetch(input(tokenized('&wait=true')));
    expect(seen[0]?.url).toBe(`${PATH}?token=q-s3cret&wait=true`);
  });

  it('uses the candidate secret url of a test call', async () => {
    const p = withHook();
    const candidate = `${origin}/hooks/candidate-s3cr3t`;
    const t = secretUrlToken('webhook', candidate);
    await p.fetch(input(t?.url ?? ''), { secrets: { webhook: candidate } });
    expect(seen[0]?.url).toBe('/hooks/candidate-s3cr3t');
  });

  it('refuses to send the secret path to another allowed origin', async () => {
    const p = withHook();
    const token = secretToken('webhook', 'surl');
    const result = await p.fetch(input(`${OTHER}/${token}`));
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'refused',
        message: 'secret url "webhook" may only be sent to its own origin',
      },
    });
    expect(requests).toBe(0);
  });

  it('checks the written origin first: one that is not allowed is refused for the origin', async () => {
    const p = withHook();
    const result = await p.fetch(input(`https://evil.example/${secretToken('webhook', 'surl')}`));
    expect(result).toMatchObject({
      ok: false,
      error: { message: 'origin https://evil.example is not allowed for plugin sonarr' },
    });
    expect(requests).toBe(0);
  });

  it('refuses user info before the token, and a secret url that holds user info', async () => {
    const p = withHook();
    const host = origin.slice('http://'.length);
    const withUser = await p.fetch(
      input(`http://user:pw@${host}/${secretToken('webhook', 'surl')}`),
    );
    expect(withUser).toMatchObject({
      ok: false,
      error: { kind: 'refused', message: 'credentials in the url are not allowed' },
    });
    const stored = withHook(`http://user:pw@${host}${PATH}`);
    const result = await stored.fetch(input(`${origin}/${secretToken('webhook', 'surl')}`));
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'refused', message: 'credentials in the url are not allowed' },
    });
    expect(requests).toBe(0);
  });

  it('refuses a secret url whose scheme is not http(s)', async () => {
    const p = withHook(`ftp://${origin.slice('http://'.length)}${PATH}`);
    const result = await p.fetch(input(`${origin}/${secretToken('webhook', 'surl')}`));
    expect(result).toMatchObject({ ok: false, error: { kind: 'refused' } });
    expectNoSecret(result);
    expect(requests).toBe(0);
  });

  it('refuses the token anywhere but the start of the url', async () => {
    const p = withHook();
    const token = secretToken('webhook', 'surl');
    const refused = 'secret url "webhook" may only be the start of the request url';
    for (const extra of [
      { url: `${origin}/x/${token}` },
      { url: `${origin}/x?u=${token}` },
      { url: `${origin}/x`, headers: { 'X-Hook': token } },
      { url: `${origin}/x`, method: 'POST' as const, body: { hook: token } },
      { url: `${origin}/x`, auth: { bearer: token } },
      { url: `${tokenized()}/${token}` },
    ]) {
      const { url, ...rest } = extra;
      const result = await p.fetch(input(url, rest));
      expect(result, url).toEqual({ ok: false, error: { kind: 'refused', message: refused } });
    }
    expect(requests).toBe(0);
  });

  it('refuses any other token kind of a secret url field', async () => {
    const p = withHook();
    for (const enc of ['raw', 'url', 'form', 'b64', 'b64url'] as const) {
      const result = await p.fetch(
        input(`${origin}/x`, { headers: { 'X-Hook': secretToken('webhook', enc) } }),
      );
      expect(result, enc).toMatchObject({ ok: false, error: { kind: 'refused' } });
    }
    expect(requests).toBe(0);
  });

  it('refuses a secret url token for a field the policy does not list as one', async () => {
    const p = proxy();
    p.setSecrets({ apiKey: `${origin}${PATH}` });
    const result = await p.fetch(input(`${origin}/${secretToken('apiKey', 'surl')}`));
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'refused',
        message: 'secret "apiKey" is not a secret url of this integration',
      },
    });
    expect(requests).toBe(0);
  });

  it('refuses a "." or ".." segment after the secret url', async () => {
    const p = withHook();
    for (const rest of [
      '/../other',
      '/./x',
      '/%2e%2e/x',
      '/%2E/x',
      '\\..\\x',
      '/.\t./x',
      '/.%2e/x',
      '/..',
    ]) {
      const result = await p.fetch(input(tokenized(rest)));
      expect(result, rest).toEqual({
        ok: false,
        error: {
          kind: 'refused',
          message: 'a "." or ".." segment after a secret url is not allowed',
        },
      });
    }
    expect(requests).toBe(0);
  });

  it('follows a redirect only on the same origin, and names no part of the url', async () => {
    setHandler((req, res) => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
      if (req.url === PATH) {
        res.statusCode = 302;
        res.setHeader('location', `${OTHER}${PATH}`);
      }
      res.end();
    });
    const p = withHook();
    const result = await p.fetch(input(tokenized()));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'refused', message: 'redirect to another origin is not allowed' },
    });
    expect(seen).toHaveLength(1);
  });

  it('refuses the bare redacted placeholder, which stands for a form the host could not tokenize', async () => {
    const p = withHook();
    const result = await p.fetch(input(`${origin}/[redacted]`));
    expect(result).toMatchObject({ ok: false, error: { kind: 'refused' } });
    expect(requests).toBe(0);
  });
});
