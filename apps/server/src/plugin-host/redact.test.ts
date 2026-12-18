import { describe, expect, it } from 'vitest';
import {
  createRedactor,
  createTokenizer,
  redactJson,
  secretUrlForms,
  secretUrlToken,
  tokenizeJson,
} from './redact.ts';

describe('createRedactor', () => {
  it('replaces the secret wherever it appears', () => {
    expect(createRedactor(['hook-secret-7f3a'])('token=hook-secret-7f3a&x')).toBe(
      'token=[redacted]&x',
    );
  });

  it('also replaces the url-encoded, base64 and base64url forms', () => {
    const secret = 'a b/c+d?e=f~';
    const redact = createRedactor([secret]);
    expect(redact(`q=${encodeURIComponent(secret)}`)).toBe('q=[redacted]');
    expect(redact(`Basic ${Buffer.from(secret).toString('base64')}`)).toBe('Basic [redacted]');
    expect(redact(Buffer.from(secret).toString('base64url'))).toBe('[redacted]');
  });

  it('ignores secrets shorter than 4 characters', () => {
    expect(createRedactor(['abc', ''])('abc abc')).toBe('abc abc');
  });

  it('replaces the longest secret first', () => {
    expect(createRedactor(['secret', 'secret-long'])('x secret-long y secret')).toBe(
      'x [redacted] y [redacted]',
    );
  });
});

describe('redactJson', () => {
  it('walks arrays and objects and leaves non-strings alone', () => {
    const redact = createRedactor(['K-SECRET-9']);
    expect(
      redactJson(redact, {
        reason: 'key K-SECRET-9',
        list: ['K-SECRET-9', 1, null, true],
        nested: { deep: [{ v: 'x K-SECRET-9 y' }] },
        'K-SECRET-9': 'keys are not values',
      }),
    ).toEqual({
      reason: 'key [redacted]',
      list: ['[redacted]', 1, null, true],
      nested: { deep: [{ v: 'x [redacted] y' }] },
      'K-SECRET-9': 'keys are not values',
    });
  });
});

describe('createRedactor, alignments and escapes', () => {
  it('finds the secret inside base64 of a prefixed value at every byte alignment', () => {
    const secret = 'hook-secret-7f3a';
    const redact = createRedactor([secret]);
    for (const prefix of ['', 'u:', 'us:', 'user:', 'admin:']) {
      for (const suffix of ['', 'x', 'xy']) {
        const out = redact(Buffer.from(`${prefix}${secret}${suffix}`).toString('base64'));
        expect(out, `${prefix}|${suffix}`).toContain('[redacted]');
        expect(out, `${prefix}|${suffix}`).not.toContain(secret);
      }
    }
  });

  it('finds the JSON-escaped form', () => {
    const secret = 'pa"ss\\word1';
    const text = JSON.stringify({ k: secret });
    expect(createRedactor([secret])(text)).toBe('{"k":"[redacted]"}');
  });
});

describe('form-urlencoded secrets', () => {
  const secret = "pa ss!(w)'o~r*d1";
  const tokenize = createTokenizer([{ path: 'apiKey', value: secret }], createRedactor([secret]));
  const formEncoded = new URLSearchParams([['', secret]]).toString().slice(1);

  it('is a form the plain redactor and the tokenizer both know', () => {
    expect(formEncoded).toContain('+');
    expect(formEncoded).toMatch(/%21|%28/);
    expect(createRedactor([secret])(`a=${formEncoded}`)).toBe('a=[redacted]');
  });

  it('is tokenized in a url written by URLSearchParams and in a form body', () => {
    const url = new URL('https://api.example.test/v1');
    url.searchParams.set('key', secret);
    const out = tokenize(url.toString());
    expect(out).toBe('https://api.example.test/v1?key=__TRANSCODA_SECRET__apiKey__form__');
    const body = tokenize(new URLSearchParams({ key: secret, x: '1' }).toString());
    expect(body).toBe('key=__TRANSCODA_SECRET__apiKey__form__&x=1');
    for (const text of [out, body]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(formEncoded);
    }
  });
});

describe('createTokenizer', () => {
  const secret = 'K-SEC>>??9 x';
  const tokenize = createTokenizer([{ path: 'apiKey', value: secret }], createRedactor([secret]));

  it('writes one token per form found, naming the field and the encoding', () => {
    expect(tokenize(`a ${secret} b`)).toBe('a __TRANSCODA_SECRET__apiKey__raw__ b');
    expect(tokenize(`?k=${encodeURIComponent(secret)}`)).toBe(
      '?k=__TRANSCODA_SECRET__apiKey__url__',
    );
    expect(tokenize(Buffer.from(secret).toString('base64'))).toBe(
      '__TRANSCODA_SECRET__apiKey__b64__',
    );
    expect(tokenize(Buffer.from(secret).toString('base64url'))).toBe(
      '__TRANSCODA_SECRET__apiKey__b64url__',
    );
  });

  it('uses only [A-Za-z0-9_.] in a token', () => {
    const t = createTokenizer([{ path: 'a-b c', value: 'longsecret' }], (s) => s);
    expect(t('longsecret')).toMatch(/^__TRANSCODA_SECRET__[A-Za-z0-9_.]+__raw__$/);
  });

  it('still redacts a form the tokens do not cover, outside the tokens', () => {
    const basic = Buffer.from(`user:${secret}`).toString('base64');
    const out = tokenize(`Basic ${basic} and ${secret}`);
    // Only the unalignable edge characters of the base64 remain.
    expect(out).toMatch(/^Basic \w*\[redacted\]\w*=* and __TRANSCODA_SECRET__apiKey__raw__$/);
    expect(out).not.toContain(basic.slice(8, 20));
  });

  it('rewrites strings inside JSON values', () => {
    expect(tokenizeJson(tokenize, { h: { a: [`Bearer ${secret}`] } })).toEqual({
      h: { a: ['Bearer __TRANSCODA_SECRET__apiKey__raw__'] },
    });
  });

  it('is the plain redactor when there are no secrets', () => {
    expect(createTokenizer([], (s) => s.toUpperCase())('abc')).toBe('ABC');
  });
});

describe('secret urls (secretUrl(), SDK 1.12)', () => {
  const hook = 'https://hooks.example.test/api/webhooks/1234/s3cr3t-Token?thread=77';
  const tokenize = createTokenizer(
    [{ path: 'webhook', value: hook, url: true }],
    createRedactor([hook]),
  );

  it('stands for the whole url with its origin and a surl token, never its path or query', () => {
    expect(secretUrlToken('webhook', hook)).toEqual({
      form: hook,
      url: 'https://hooks.example.test/__TRANSCODA_SECRET__webhook__surl__',
    });
    expect(tokenize(`${hook}&wait=true`)).toBe(
      'https://hooks.example.test/__TRANSCODA_SECRET__webhook__surl__&wait=true',
    );
  });

  it('looks for the normalized url, which is what the plugin holds', () => {
    const raw = 'https://Hooks.Example.test:443/api/webhooks/1234/s3cr3t-Token';
    const t = createTokenizer([{ path: 'webhook', value: raw, url: true }], createRedactor([raw]));
    expect(t('https://hooks.example.test/api/webhooks/1234/s3cr3t-Token')).toBe(
      'https://hooks.example.test/__TRANSCODA_SECRET__webhook__surl__',
    );
  });

  it('turns no other form of it into a token: those are redacted, so the proxy refuses them', () => {
    const out = tokenize(
      `?u=${encodeURIComponent(hook)} and ${Buffer.from(hook).toString('base64')}`,
    );
    expect(out).not.toContain('__TRANSCODA_SECRET__');
    expect(out).toBe('?u=[redacted] and [redacted]');
  });

  it('redacts the part after the origin, whole or cut up, as written or normalized', () => {
    const redact = createRedactor([
      'https://Hooks.Example.test/api/webhooks/1234/s3cr3t-Token?thread=77',
    ]);
    for (const text of [
      'https://hooks.example.test/api/webhooks/1234/s3cr3t-Token?thread=77',
      'posted to /api/webhooks/1234/s3cr3t-Token?thread=77',
      'path /api/webhooks/1234/s3cr3t-Token only',
      'query ?thread=77 only',
    ]) {
      expect(redact(text), text).toContain('[redacted]');
      expect(redact(text), text).not.toMatch(/s3cr3t|thread=77/);
    }
    expect(redact('https://hooks.example.test/')).toBe('https://hooks.example.test/');
  });

  it('redacts the credential on its own: the last segments, each segment, each query part', () => {
    const tok = 'Zx9-s3cr3tTokenValue_0123';
    const path = createRedactor([`https://hooks.example.test/api/webhooks/4417/${tok}`]);
    for (const text of [tok, `4417/${tok}`, `webhooks/4417/${tok}`, '4417']) {
      expect(path(`echo: ${text}`), text).toBe('echo: [redacted]');
    }
    // Shorter than the minimum: left readable.
    expect(path('the api answered')).toBe('the api answered');
    const query = createRedactor(['https://hooks.example.test/hook?key=S3cr3t%2BKey&x=1']);
    for (const text of ['key=S3cr3t%2BKey', 'S3cr3t%2BKey', 'S3cr3t+Key']) {
      expect(query(`echo: ${text}`), text).toBe('echo: [redacted]');
    }
  });

  it('redacts a log line holding only one part, as written or percent-decoded', () => {
    // Each part alone, never the whole url, so only the url-part forms can catch it.
    const id = 'HookId-7e1c4a9b03f6';
    const token = 'S3cr3tHook%3AToken-d29f6b1e8a47';
    const value = 'Q%2Bs3cr3tKey-4c8e0a7d19b5';
    const redact = createRedactor([
      `https://hooks.example.test/api/hooks/${id}/${token}?key=${value}&x=1`,
    ]);
    const decode = (text: string) => decodeURIComponent(text);
    for (const text of [
      token,
      decode(token),
      `${id}/${token}`,
      `${id}/${decode(token)}`,
      value,
      decode(value),
      `key=${value}`,
      `key=${decode(value)}`,
    ]) {
      expect(redact(`posted: ${text} (200)`), text).toBe('posted: [redacted] (200)');
    }
  });

  it('never lets those parts through the fetch channel in the clear', () => {
    const tok = 'Zx9-s3cr3tTokenValue_0123';
    const value = `https://hooks.example.test/api/hooks/4417/${tok}?key=Q-s3cr3t`;
    const t = createTokenizer([{ path: 'webhook', value, url: true }], createRedactor([value]));
    for (const text of [tok, `4417/${tok}`, 'key=Q-s3cr3t', 'Q-s3cr3t']) {
      const out = t(`https://other.example.test/x?echo=${text}`);
      expect(out, text).not.toContain(text);
      expect(out, text).toContain('[redacted]');
    }
    // The secret url itself still becomes its token, its origin untouched even though a path
    // segment of the secret ("hooks") is also part of the host name.
    expect(t(`${value}&wait=true`)).toBe(
      'https://hooks.example.test/__TRANSCODA_SECRET__webhook__surl__&wait=true',
    );
  });

  it('has no url forms for a secret that is not an http(s) url', () => {
    expect(secretUrlForms('K-123456')).toEqual([]);
    expect(secretUrlForms('ftp://files.example.test/s3cr3t')).toEqual([]);
    expect(secretUrlToken('webhook', 'not a url')).toBeNull();
  });
});
