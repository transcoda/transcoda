import { describe, expect, it } from 'vitest';
import trustedRoot from '../../platform/sigstore-trusted-root.json' with { type: 'json' };
import {
  attestationChecker,
  expectedSigners,
  fetchAttestations,
  verifyAttestations,
} from './attestation.ts';
import sample from './fixtures/attestations-sample.json' with { type: 'json' };

// The recorded answer of GitHub's attestation API for bazarr 1.1.0 from the official plugins
// repository: a release attestation (skipped) and the build provenance (verified offline).
const SHA = 'f2d23552c0784861348a5c19658acf8871619200b8a9f6c0668383899049be79';
const TARGET = { name: 'bazarr', version: '1.1.0', sha256: SHA };
const bundles = () =>
  structuredClone(sample.attestations.map((a) => a.bundle)) as Record<string, unknown>[];

const answer = (status: number, body: unknown) =>
  (async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
    })) as unknown as typeof fetch;

describe('verifyAttestations', () => {
  it('accepts the release workflow build provenance for the bundle digest', () => {
    expect(verifyAttestations(bundles(), TARGET)).toEqual({
      ok: true,
      attestedBy:
        'https://github.com/transcoda/transcoda-plugins/.github/workflows/release.yml@refs/tags/bazarr-v1.1.0',
    });
  });

  it('refuses when nothing attests this digest', () => {
    const r = verifyAttestations(bundles(), { ...TARGET, sha256: 'b'.repeat(64) });
    expect(r).toEqual({ ok: false, reason: 'no build provenance attestation for this bundle' });
    expect(verifyAttestations([], TARGET).ok).toBe(false);
  });

  it('refuses an attestation made for another release of the plugin', () => {
    const r = verifyAttestations(bundles(), { ...TARGET, version: '1.2.0' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("not by transcoda/transcoda-plugins's release workflow");
  });

  it('refuses a bundle whose signature does not match its statement', () => {
    const list = bundles();
    const provenance = list[1] as { dsseEnvelope: { signatures: Array<{ sig: string }> } };
    const sig = Buffer.from(provenance.dsseEnvelope.signatures[0]?.sig ?? '', 'base64');
    sig[sig.length - 1] = (sig[sig.length - 1] ?? 0) ^ 1;
    provenance.dsseEnvelope.signatures[0] = { sig: sig.toString('base64') };
    const r = verifyAttestations(list, TARGET);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/^the attestation does not verify/);
  });

  it('skips input that is not a Sigstore bundle', () => {
    expect(verifyAttestations([{}, 'x', null], TARGET).ok).toBe(false);
  });
});

describe('expectedSigners', () => {
  it('names the release workflow at the tag and at main', () => {
    expect(expectedSigners(TARGET)).toEqual([
      'https://github.com/transcoda/transcoda-plugins/.github/workflows/release.yml@refs/tags/bazarr-v1.1.0',
      'https://github.com/transcoda/transcoda-plugins/.github/workflows/release.yml@refs/heads/main',
    ]);
  });
});

describe('fetchAttestations', () => {
  it('asks GitHub for the digest in the official repository, with a User-Agent', async () => {
    let asked = '';
    let headers: Record<string, string> = {};
    const fetchFn = (async (url: string, init: { headers: Record<string, string> }) => {
      asked = url;
      headers = init.headers;
      return new Response(JSON.stringify(sample));
    }) as unknown as typeof fetch;
    const r = await fetchAttestations(fetchFn, SHA, null, 1000);
    expect(asked).toBe(
      `https://api.github.com/repos/transcoda/transcoda-plugins/attestations/sha256:${SHA}`,
    );
    // GitHub's API answers 403 to a request without one.
    expect(headers['user-agent']).toBe('transcoda');
    expect(r.ok && r.bundles.length).toBe(2);
  });

  it('reads a 404 as no attestations', async () => {
    expect(await fetchAttestations(answer(404, '{}'), SHA, null, 1000)).toEqual({
      ok: true,
      bundles: [],
    });
  });

  it('gives a reason for a server error, an oversized answer and a timeout', async () => {
    expect(await fetchAttestations(answer(503, ''), SHA, null, 1000)).toEqual({
      ok: false,
      reason: "GitHub's attestation API answered HTTP 503",
    });
    const huge = `{"attestations":[${'0,'.repeat(600_000)}0]}`;
    expect(await fetchAttestations(answer(200, huge), SHA, null, 1000)).toEqual({
      ok: false,
      reason: "GitHub's attestation answer is too large",
    });
    const hang = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    expect(await fetchAttestations(hang, SHA, null, 20)).toEqual({
      ok: false,
      reason: "could not reach GitHub's attestation API: timed out",
    });
  });
});

describe('attestationChecker', () => {
  it('fetches and verifies', async () => {
    const check = attestationChecker({ token: null, fetchFn: answer(200, sample) });
    expect((await check(TARGET)).ok).toBe(true);
    expect((await check({ ...TARGET, sha256: 'c'.repeat(64) })).ok).toBe(false);
  });
});

describe('the bundled trusted root', () => {
  it("is Sigstore's public-good instance", () => {
    expect(trustedRoot.tlogs.map((t) => t.baseUrl)).toContain('https://rekor.sigstore.dev');
    expect(trustedRoot.certificateAuthorities.map((c) => c.uri)).toContain(
      'https://fulcio.sigstore.dev',
    );
  });
});
