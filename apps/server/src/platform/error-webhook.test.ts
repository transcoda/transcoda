import { describe, expect, it } from 'vitest';
import { parseErrorWebhookUrl } from './error-webhook.ts';

describe('parseErrorWebhookUrl', () => {
  it('reads a URL with its path and query, and names the host for the log', () => {
    expect(parseErrorWebhookUrl(' https://relay.example.net/webhook/abc?token=s3cret ')).toEqual({
      url: 'https://relay.example.net/webhook/abc?token=s3cret',
      authorization: null,
      host: 'relay.example.net',
    });
  });

  it('allows http and keeps a port', () => {
    expect(parseErrorWebhookUrl('http://192.0.2.10:5678/webhook/errors')).toEqual({
      url: 'http://192.0.2.10:5678/webhook/errors',
      authorization: null,
      host: '192.0.2.10:5678',
    });
  });

  it('turns user:password into a Basic header and takes it out of the URL', () => {
    const t = parseErrorWebhookUrl('https://bot:p%40ss@relay.example.net/hook');
    expect(t.url).toBe('https://relay.example.net/hook');
    expect(t.authorization).toBe(`Basic ${Buffer.from('bot:p@ss').toString('base64')}`);
    expect(t.host).toBe('relay.example.net');
  });

  it.each([
    'not a url',
    '',
    'ftp://relay.example.net/hook',
    'file:///etc/passwd',
    'https://relay.example.net/hook#frag',
  ])('refuses %j without repeating it', (value) => {
    expect(() => parseErrorWebhookUrl(value)).toThrow(/^must be an http or https URL/);
    try {
      parseErrorWebhookUrl(value);
    } catch (err) {
      if (value !== '') expect((err as Error).message).not.toContain(value);
    }
  });
});
