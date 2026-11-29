import { describe, expect, it } from 'vitest';
import { parseErrorTrackerDsn } from './error-tracker.ts';

describe('parseErrorTrackerDsn', () => {
  it('reads a GlitchTip or Sentry DSN into the envelope URL, the key and the host', () => {
    expect(parseErrorTrackerDsn('https://abc123@tracker.example.net/7')).toEqual({
      envelopeUrl: 'https://tracker.example.net/api/7/envelope/',
      publicKey: 'abc123',
      host: 'tracker.example.net',
    });
  });

  it('keeps a port and a path prefix, and drops a trailing slash', () => {
    expect(parseErrorTrackerDsn(' http://k1@192.0.2.10:8000/sentry/42/ ')).toEqual({
      envelopeUrl: 'http://192.0.2.10:8000/sentry/api/42/envelope/',
      publicKey: 'k1',
      host: '192.0.2.10:8000',
    });
  });

  it('accepts a legacy secret key and never uses it', () => {
    const t = parseErrorTrackerDsn('https://pub:secret@tracker.example.net/3');
    expect(t.publicKey).toBe('pub');
    expect(JSON.stringify(t)).not.toContain('secret');
  });

  it.each([
    'not a url',
    'ftp://k@tracker.example.net/1',
    'https://tracker.example.net/1',
    'https://k@tracker.example.net/',
    'https://k@tracker.example.net/project',
    'https://k@tracker.example.net/1?x=1',
    'https://k@tracker.example.net/1#x',
    'https://k%20y@tracker.example.net/1',
  ])('refuses %s without repeating it', (dsn) => {
    expect(() => parseErrorTrackerDsn(dsn)).toThrow(/^must be a DSN like https:\/\/<key>@<host>/);
    try {
      parseErrorTrackerDsn(dsn);
    } catch (err) {
      expect((err as Error).message).not.toContain('tracker.example.net');
    }
  });
});
