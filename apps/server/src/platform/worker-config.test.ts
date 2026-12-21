import { describe, expect, it } from 'vitest';
import { parseWorkerConfig, type WorkerEnv } from './worker-config.ts';

const env = (over: Partial<WorkerEnv> = {}): WorkerEnv => ({
  mode: 'worker',
  serverUrl: 'https://transcoda.example:8080',
  token: 'tcd_secret',
  tokenFile: undefined,
  name: undefined,
  maxSlots: undefined,
  ...over,
});
const noFile = () => {
  throw new Error('no file');
};

describe('parseWorkerConfig', () => {
  it('is null for the server', () => {
    expect(parseWorkerConfig(env({ mode: undefined }), noFile)).toBeNull();
    expect(parseWorkerConfig(env({ mode: 'server' }), noFile)).toBeNull();
  });

  it('reads the server, the token, the name and the slots', () => {
    expect(
      parseWorkerConfig(
        env({ serverUrl: 'http://192.0.2.10:8080/', name: 'Attic', maxSlots: '2' }),
        noFile,
      ),
    ).toEqual({
      serverUrl: 'http://192.0.2.10:8080',
      plainHttp: true,
      token: 'tcd_secret',
      name: 'Attic',
      maxSlots: 2,
    });
    expect(parseWorkerConfig(env({ serverUrl: 'http://localhost:8080' }), noFile)?.plainHttp).toBe(
      false,
    );
    expect(
      parseWorkerConfig(env({ token: undefined, tokenFile: '/run/secrets/t' }), () => ' tcd_f\n')
        ?.token,
    ).toBe('tcd_f');
  });

  it.each([
    [{ mode: 'both' }, 'TRANSCODA_MODE must be server or worker'],
    [{ serverUrl: undefined }, 'TRANSCODA_SERVER_URL is required'],
    [{ serverUrl: 'ftp://x' }, 'must start with http'],
    [{ serverUrl: 'https://x/transcoda' }, 'without a path'],
    [{ serverUrl: 'https://u:p@x' }, 'must not hold a user'],
    [{ token: undefined }, 'TRANSCODA_WORKER_TOKEN or TRANSCODA_WORKER_TOKEN_FILE is required'],
    [{ tokenFile: '/t' }, 'not both'],
    [{ token: undefined, tokenFile: 'rel' }, 'must be an absolute path'],
    [{ token: undefined, tokenFile: '/missing' }, 'could not be read'],
    [{ maxSlots: '0' }, 'from 1 to 64'],
    [{ maxSlots: '65' }, 'from 1 to 64'],
    [{ name: 'a/b' }, 'TRANSCODA_WORKER_NAME'],
  ])('refuses %j', (over, why) => {
    expect(() => parseWorkerConfig(env(over), noFile)).toThrow(why);
  });

  it('never puts the token in an error', () => {
    try {
      parseWorkerConfig(env({ serverUrl: 'nope' }), noFile);
    } catch (err) {
      expect(String(err)).not.toContain('tcd_secret');
    }
  });
});
