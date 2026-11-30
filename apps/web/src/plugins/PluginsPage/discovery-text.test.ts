import { describe, expect, it } from 'vitest';
import {
  filledText,
  listWords,
  lookedText,
  noneFoundText,
  rateLimitedText,
  viaWord,
} from './discovery-text.ts';

const looked = {
  names: ['jellyseerr', 'overseerr', 'seerr'],
  gateway: '192.168.1.1',
  broadcast: false,
  networks: [],
  ports: [5055],
  bridge: false,
};

describe('discovery text', () => {
  it('lists words', () => {
    expect(listWords([])).toBe('');
    expect(listWords(['a'])).toBe('a');
    expect(listWords(['a', 'b', 'c'])).toBe('a, b and c');
  });

  it('says what a search looked at', () => {
    expect(lookedText(looked)).toBe(
      'Looked at the names jellyseerr, overseerr and seerr and the gateway 192.168.1.1, on port 5055.',
    );
    expect(
      lookedText({
        ...looked,
        names: [],
        gateway: null,
        broadcast: true,
        networks: ['10.0.0.0/24'],
        ports: [8096, 8920],
      }),
    ).toBe(
      'Looked at servers that answer on the network and the addresses on 10.0.0.0/24, on ports 8096 and 8920.',
    );
  });

  it('nothing found: outside Docker it offers the local network, then the address', () => {
    expect(noneFoundText('Seerr', looked, false)).toEqual([
      'No Seerr found. Looked at the names jellyseerr, overseerr and seerr and the gateway 192.168.1.1, on port 5055.',
      'Search the local network too, or type its address (for example http://192.168.1.20:5055).',
    ]);
    expect(
      noneFoundText('Seerr', { ...looked, networks: ['192.168.1.0/24'] }, true).slice(1),
    ).toEqual([
      'The search stopped after 10 seconds; some addresses were not checked.',
      'Type its address instead (for example http://192.168.1.20:5055).',
    ]);
  });

  it('a find is named by product, version and name, and how it was found is a word', () => {
    const f = {
      url: 'http://192.168.1.20:8096',
      product: 'Jellyfin',
      name: 'Den',
      version: '10.10.3',
      via: 'broadcast' as const,
    };
    expect(filledText(f, true)).toBe(
      'Found Jellyfin 10.10.3 “Den” at http://192.168.1.20:8096. Enter its API key, then Save and test.',
    );
    expect(filledText({ ...f, name: null, version: null }, false)).toBe(
      'Found Jellyfin at http://192.168.1.20:8096. Save and test to use it.',
    );
    expect(viaWord('gateway', { ...looked, bridge: true })).toBe('Docker host');
    expect(viaWord('gateway', looked)).toBe('gateway');
    expect(viaWord('broadcast', looked)).toBe('announced');
  });

  it('a refused search: running, or too many', () => {
    expect(rateLimitedText(10)).toBe('A search is already running; try again in a moment.');
    expect(rateLimitedText(45)).toBe('Too many searches; try again in 1 minute.');
    expect(rateLimitedText(240)).toBe('Too many searches; try again in 4 minutes.');
  });
});
