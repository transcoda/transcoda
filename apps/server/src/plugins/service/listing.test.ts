import type { JsonValue } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { detailOf, type RowParts, summaryOf } from './listing.ts';
import type { Installed } from './types.ts';

const trigger = (id: string, auth: JsonValue) => ({
  id,
  title: 'Import',
  description: 'Queues imported files.',
  icon: 'download',
  settingsSchema: {},
  auth,
});

const rec = (triggers: Installed['triggers']): Installed => ({
  name: 'arr',
  version: '1.2.0',
  enabled: true,
  catalogUrl: null,
  sha256: 'abc',
  manifest: { name: 'arr', version: '1.2.0', sdk: '^1' } as Installed['manifest'],
  nodes: [],
  integration: null,
  triggers,
  signedBy: null,
  installedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  dev: false,
});

const parts = (publicUrl: string | null): RowParts => ({
  status: () => ({ state: 'running', stateReason: null, nextRestartAt: null }),
  blocked: () => null,
  updateOf: () => null,
  lastTest: () => null,
  provenance: () => undefined,
  refuted: () => false,
  workflowIndex: () => null,
  publicUrl,
});

describe('detailOf: triggers', () => {
  it('gives each trigger its webhook path, its URL under TRANSCODA_PUBLIC_URL and its auth', () => {
    const detail = detailOf(
      rec([trigger('import', { basic: true }), trigger('keyed', { header: 'x-api-key' })]),
      parts('https://transcoda.example.net'),
    );
    expect(detail.triggers.map(({ id, path, url, auth }) => ({ id, path, url, auth }))).toEqual([
      {
        id: 'import',
        path: '/api/triggers/arr/import',
        url: 'https://transcoda.example.net/api/triggers/arr/import',
        auth: { kind: 'basic' },
      },
      {
        id: 'keyed',
        path: '/api/triggers/arr/keyed',
        url: 'https://transcoda.example.net/api/triggers/arr/keyed',
        auth: { kind: 'header', header: 'x-api-key' },
      },
    ]);
  });

  it('has no URL without TRANSCODA_PUBLIC_URL, and no auth for one core does not know', () => {
    const [t] = detailOf(rec([trigger('import', { query: 'key' })]), parts(null)).triggers;
    expect(t).toMatchObject({ path: '/api/triggers/arr/import', url: null, auth: null });
  });

  it('encodes a trigger id that is not URL-safe', () => {
    const [t] = detailOf(rec([trigger('on import', { basic: true })]), parts(null)).triggers;
    expect(t?.path).toBe('/api/triggers/arr/on%20import');
  });
});

describe('summaryOf: declarative', () => {
  const claiming = (claim: boolean | undefined): Installed => {
    const r = rec([]);
    return {
      ...r,
      manifest: { ...r.manifest, ...(claim === undefined ? {} : { declarative: claim }) },
    };
  };

  it('says declarative only for a stored claim the bytes have not refuted', () => {
    expect(summaryOf(claiming(true), parts(null)).declarative).toBe(true);
    expect(summaryOf(claiming(true), { ...parts(null), refuted: () => true }).declarative).toBe(
      false,
    );
    expect(summaryOf(claiming(undefined), parts(null)).declarative).toBe(false);
    expect(summaryOf(claiming(false), parts(null)).declarative).toBe(false);
  });
});

describe('summaryOf: testedWith', () => {
  it('carries the stored tested builds, and null when the release does not say', () => {
    const r = rec([]);
    const testedWith = { sonarr: ['4.0.20.3014', '5.0.0.3041'] };
    const tested = summaryOf({ ...r, manifest: { ...r.manifest, testedWith } }, parts(null));
    expect(tested.testedWith).toEqual(testedWith);
    expect(summaryOf(r, parts(null)).testedWith).toBeNull();
  });
});
