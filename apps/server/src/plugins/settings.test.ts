import type { PluginManifest } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { changedFields, policyOf } from './settings.ts';
import { TEST_MANIFEST } from './testing/fake-child.ts';

const integration = (allowedOrigins: string[]) => ({ settingsSchema: {}, allowedOrigins });
const settings = { url: 'http://sonarr.lan:8989/api', allowInsecureTls: true };

describe('policyOf', () => {
  it("allows the manifest's network list, resolved against the settings", () => {
    const manifest: PluginManifest = {
      ...TEST_MANIFEST,
      network: [{ setting: 'url', label: 'Server URL' }, { origin: 'https://api.example.test' }],
    };
    expect(
      policyOf(
        { manifest, integration: integration(['$settings.url', 'https://api.example.test']) },
        settings,
      ),
    ).toEqual({
      allowedOrigins: ['http://sonarr.lan:8989', 'https://api.example.test'],
      allowInsecureTls: true,
    });
  });

  it("never allows an origin the integration asks for that the manifest's list leaves out", () => {
    const manifest: PluginManifest = {
      ...TEST_MANIFEST,
      network: [{ setting: 'url', label: 'Server URL' }],
    };
    const policy = policyOf(
      { manifest, integration: integration(['$settings.url', 'https://other.example.test']) },
      settings,
    );
    expect(policy.allowedOrigins).toEqual(['http://sonarr.lan:8989']);
  });

  it("uses the integration's own list for a manifest built before SDK 1.3.0", () => {
    expect(
      policyOf(
        { manifest: TEST_MANIFEST, integration: integration(['https://api.example.test']) },
        {},
      ),
    ).toEqual({ allowedOrigins: ['https://api.example.test'], allowInsecureTls: false });
  });

  it('allows nothing without an integration', () => {
    const manifest: PluginManifest = {
      ...TEST_MANIFEST,
      network: [{ origin: 'https://api.example.test' }],
    };
    expect(policyOf({ manifest, integration: null }, settings)).toEqual({
      allowedOrigins: [],
      allowInsecureTls: false,
    });
  });
});

describe('changedFields', () => {
  it('names the fields added, removed or changed, sorted; a kept ciphertext is no change', () => {
    const sealed = { $enc: 'v1:abc' };
    expect(
      changedFields(
        { url: 'http://a.test', apiKey: sealed, port: 1, gone: true },
        { url: 'http://b.test', apiKey: sealed, port: 1, added: 'x' },
      ),
    ).toEqual(['added', 'gone', 'url']);
    expect(changedFields({ apiKey: sealed }, { apiKey: { $enc: 'v1:def' } })).toEqual(['apiKey']);
    expect(changedFields({}, {})).toEqual([]);
  });
});
