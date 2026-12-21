import { describe, expect, it } from 'vitest';
import { composeSnippet, imageTagOf, isPlainHttp } from './compose.ts';

describe('composeSnippet', () => {
  it('runs the same image as this server, in worker mode, with the token, a scratch folder and the worker health check', () => {
    expect(
      composeSnippet({
        name: 'Attic',
        token: 'tcd_abc',
        serverUrl: 'https://transcoda.example.net',
        version: '0.14.0',
      }),
    ).toBe(`services:
  transcoda-worker:
    image: ghcr.io/transcoda/transcoda:0.14.0
    restart: unless-stopped
    environment:
      TRANSCODA_MODE: worker
      TRANSCODA_SERVER_URL: "https://transcoda.example.net"
      TRANSCODA_WORKER_TOKEN: "tcd_abc"
      TRANSCODA_WORKER_NAME: "Attic"
    volumes:
      # Scratch space for one encode at a time: the source and the result.
      - ./scratch:/transcode
    # Healthy while its calls to the server get through (the image's own check needs a web port).
    healthcheck:
      test: ["CMD", "node", "/app/server/main.js", "--worker-health"]
      interval: 30s
`);
  });

  it('keeps every value on its own line, quoted', () => {
    const out = composeSnippet({
      name: 'a"b\\c\nd',
      token: 't',
      serverUrl: 'http://x',
      version: '1.0.0',
    });
    expect(out).toContain('TRANSCODA_WORKER_NAME: "a\\"b\\\\cd"');
    expect(out.split('\n')).toHaveLength(17);
  });
});

describe('imageTagOf', () => {
  it('is the version for a release, main for a development build', () => {
    expect(imageTagOf('0.14.0')).toBe('0.14.0');
    expect(imageTagOf('0.14.0-rc.1')).toBe('0.14.0-rc.1');
    expect(imageTagOf('0.14.0-dev+abc1234')).toBe('main');
    expect(imageTagOf('0.14.0-dev')).toBe('main');
  });
});

describe('isPlainHttp', () => {
  it('is true for http, false for https and for anything that is no URL', () => {
    expect(isPlainHttp('http://192.0.2.10:8080')).toBe(true);
    expect(isPlainHttp('https://transcoda.example.net')).toBe(false);
    expect(isPlainHttp('nonsense')).toBe(false);
  });
});
