import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findPlugin } from '../../db/repos/plugins.ts';
import type { AttestationResult, AttestationTarget } from '../trust/attestation.ts';

import { files, indexUrl, install, serve, setup, sha, update, useTestCatalog } from './testing.ts';

// The build attestation check (#438): the test catalog stands in for the official one, and the
// check itself (GitHub's API, then Sigstore) is replaced; trust/attestation.test.ts verifies a
// real recorded attestation.
const state = vi.hoisted(() => ({
  official: '',
  checked: [] as AttestationTarget[],
  answer: { ok: true, attestedBy: 'release.yml@refs/tags/example-v0.1.0' } as AttestationResult,
}));

vi.mock('../../platform/official-plugins.ts', async (original) => ({
  ...(await original<typeof import('../../platform/official-plugins.ts')>()),
  get OFFICIAL_CATALOG_URL() {
    return state.official;
  },
}));

vi.mock('../trust/attestation.ts', async (original) => ({
  ...(await original<typeof import('../trust/attestation.ts')>()),
  attestationChecker: () => async (target: AttestationTarget) => {
    state.checked.push(target);
    return state.answer;
  },
}));

useTestCatalog();

beforeEach(() => {
  state.official = indexUrl;
  state.checked = [];
  state.answer = { ok: true, attestedBy: 'release.yml@refs/tags/example-v0.1.0' };
});

describe('build attestation', () => {
  it('an official bundle without a verified attestation is refused before anything is written', async () => {
    const served = await serve('example');
    const t = setup();
    await t.deps.plugins.start();
    state.answer = { ok: false, reason: 'no build provenance attestation for this bundle' };

    expect(await install(t, 'example')).toEqual({
      ok: false,
      reason: 'build attestation not verified: no build provenance attestation for this bundle',
    });
    expect(state.checked).toEqual([
      { name: 'example', version: '0.1.0', sha256: sha(served.bundle) },
    ]);
    expect(await files(t)).toEqual([]);
    expect(findPlugin(t.db, 'example')).toBeNull();
  });

  it('a verified official bundle installs and keeps who attested it; an update is checked again', async () => {
    await serve('example');
    await serve('example', '0.2.0');
    const t = setup();
    await t.deps.plugins.start();

    const r = await install(t, 'example');
    if (!r.ok) throw new Error(r.reason);
    expect(r.plugin.provenance.attestedBy).toBe('release.yml@refs/tags/example-v0.1.0');
    expect(findPlugin(t.db, 'example')?.attestedBy).toBe('release.yml@refs/tags/example-v0.1.0');

    state.answer = { ok: false, reason: "could not reach GitHub's attestation API: timed out" };
    expect(await update(t, 'example', '0.2.0')).toEqual({
      ok: false,
      reason: "build attestation not verified: could not reach GitHub's attestation API: timed out",
    });
    expect(findPlugin(t.db, 'example')).toMatchObject({ version: '0.1.0' });

    state.answer = { ok: true, attestedBy: 'release.yml@refs/tags/example-v0.2.0' };
    const u = await update(t, 'example', '0.2.0');
    if (!u.ok) throw new Error(u.reason);
    expect(findPlugin(t.db, 'example')?.attestedBy).toBe('release.yml@refs/tags/example-v0.2.0');
    expect(state.checked.map((c) => c.version)).toEqual(['0.1.0', '0.2.0', '0.2.0']);
  });

  it('a custom catalog is not checked and stores no attestation', async () => {
    state.official = 'https://catalog.invalid/index.json';
    await serve('example');
    const t = setup();
    await t.deps.plugins.start();

    const r = await install(t, 'example');
    if (!r.ok) throw new Error(r.reason);
    expect(state.checked).toEqual([]);
    expect(r.plugin.provenance.attestedBy).toBeNull();
  });
});
