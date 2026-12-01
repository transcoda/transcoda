// Build attestations of official plugin bundles (#438): the plugins repository's release workflow
// attests each bundle's sha256 with actions/attest-build-provenance (a Sigstore bundle holding a
// signed SLSA provenance statement). Core fetches the attestations for a digest from GitHub's
// attestation API and verifies them offline against the bundled Sigstore trusted root.
import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { toSignedEntity, toTrustMaterial, Verifier } from '@sigstore/verify';
import {
  OFFICIAL_PLUGINS_REPO,
  OFFICIAL_RELEASE_WORKFLOW,
} from '../../platform/official-plugins.ts';
import trustedRootJson from '../../platform/sigstore-trusted-root.json' with { type: 'json' };
import { fetchGuarded, readLimited } from '../network/token-hosts.ts';
import { httpFetch } from './http-get.ts';

/** The answer for one digest is a few attestations of about 8 KB each. */
export const MAX_ATTESTATION_BYTES = 1024 * 1024;
export const ATTESTATION_TIMEOUT_MS = 15_000;

const GITHUB_ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com';
const SLSA_PROVENANCE = 'https://slsa.dev/provenance/v1';
const IN_TOTO_PAYLOAD = 'application/vnd.in-toto+json';
/** Fulcio's Runner Environment extension (1.3.6.1.4.1.57264.1.11). */
const RUNNER_ENVIRONMENT_OID = '1.3.6.1.4.1.57264.1.11';

export interface AttestationTarget {
  name: string;
  version: string;
  sha256: string;
}

export type AttestationResult = { ok: true; attestedBy: string } | { ok: false; reason: string };

/** Checks an official bundle's attestation; never throws. */
export type CheckAttestation = (target: AttestationTarget) => Promise<AttestationResult>;

let verifier: Verifier | null = null;

function sigstoreVerifier(): Verifier {
  verifier ??= new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trustedRootJson)), {
    tlogThreshold: 1,
    ctlogThreshold: 1,
  });
  return verifier;
}

/**
 * The certificate identities the release workflow signs with for this release: the workflow at
 * the release tag (a tag push), or at `main` (a run started by hand, which builds the tag; the
 * workflow refuses a tag that is not on `main` either way).
 */
export function expectedSigners(target: AttestationTarget): string[] {
  const base = `https://github.com/${OFFICIAL_PLUGINS_REPO}/${OFFICIAL_RELEASE_WORKFLOW}@`;
  return [`${base}refs/tags/${target.name}-v${target.version}`, `${base}refs/heads/main`];
}

/** A DER UTF8String's text (Fulcio's newer extensions); null for anything else. */
function derUtf8(value: Uint8Array): string | null {
  if (value.length < 2 || value[0] !== 0x0c || (value[1] ?? 0) >= 0x80) return null;
  return Buffer.from(value.subarray(2, 2 + (value[1] ?? 0))).toString('utf8');
}

type Identity = NonNullable<ReturnType<Verifier['verify']>['identity']>;

function oidText(identity: Identity, oid: string): string | null {
  const found = identity.oids?.find((o) => o.oid?.id.join('.') === oid);
  return found ? derUtf8(found.value) : null;
}

function statementOf(bundle: ReturnType<typeof bundleFromJSON>): unknown {
  const content = bundle.content;
  if (content.$case !== 'dsseEnvelope') return null;
  if (content.dsseEnvelope.payloadType !== IN_TOTO_PAYLOAD) return null;
  try {
    return JSON.parse(Buffer.from(content.dsseEnvelope.payload).toString('utf8'));
  } catch {
    return null;
  }
}

function attestsDigest(statement: unknown, sha256: string): boolean {
  if (typeof statement !== 'object' || statement === null) return false;
  const s = statement as { predicateType?: unknown; subject?: unknown };
  if (s.predicateType !== SLSA_PROVENANCE || !Array.isArray(s.subject)) return false;
  return s.subject.some(
    (sub: unknown) =>
      typeof sub === 'object' &&
      sub !== null &&
      (sub as { digest?: { sha256?: unknown } }).digest?.sha256 === sha256,
  );
}

/**
 * Verifies serialized Sigstore bundles offline and returns the first one that is a build
 * provenance for `target.sha256`, signed through Sigstore's public-good instance by the official
 * release workflow on a GitHub-hosted runner. Bundles of other kinds (GitHub's release
 * attestations, other subjects) are skipped; the reason names the closest miss.
 */
export function verifyAttestations(
  bundles: unknown[],
  target: AttestationTarget,
): AttestationResult {
  const signers = expectedSigners(target);
  let reason = 'no build provenance attestation for this bundle';
  for (const raw of bundles) {
    let bundle: ReturnType<typeof bundleFromJSON>;
    try {
      bundle = bundleFromJSON(raw);
    } catch {
      continue;
    }
    if (!attestsDigest(statementOf(bundle), target.sha256)) continue;
    let identity: Identity | undefined;
    try {
      identity = sigstoreVerifier().verify(toSignedEntity(bundle), {
        extensions: { issuer: GITHUB_ACTIONS_ISSUER },
      }).identity;
    } catch (err) {
      reason = `the attestation does not verify: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }
    const san = identity?.subjectAlternativeName ?? '';
    if (identity === undefined || !signers.includes(san)) {
      reason = `the attestation was signed by ${san || 'an unknown identity'}, not by ${OFFICIAL_PLUGINS_REPO}'s release workflow for ${target.name} ${target.version}`;
      continue;
    }
    if (oidText(identity, RUNNER_ENVIRONMENT_OID) !== 'github-hosted') {
      reason = 'the attestation was not made on a GitHub-hosted runner';
      continue;
    }
    return { ok: true, attestedBy: san };
  }
  return { ok: false, reason };
}

/**
 * Fetches the attestations GitHub keeps for `sha256` in the official plugins repository: one
 * request, at most `MAX_ATTESTATION_BYTES`, within `timeoutMs`. The catalog token, when set, goes
 * only to GitHub's hosts (it raises the API's rate limit).
 */
export async function fetchAttestations(
  fetchFn: typeof fetch,
  sha256: string,
  token: string | null,
  timeoutMs: number,
): Promise<{ ok: true; bundles: unknown[] } | { ok: false; reason: string }> {
  const url = `https://api.github.com/repos/${OFFICIAL_PLUGINS_REPO}/attestations/sha256:${sha256}`;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetchGuarded(
      fetchFn,
      url,
      // GitHub's API refuses a request without a User-Agent.
      { headers: { accept: 'application/vnd.github+json', 'user-agent': 'transcoda' }, signal },
      token,
    );
    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: true, bundles: [] };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, reason: `GitHub's attestation API answered HTTP ${res.status}` };
    }
    const body = await readLimited(res, MAX_ATTESTATION_BYTES);
    if (body === null) return { ok: false, reason: "GitHub's attestation answer is too large" };
    const doc = JSON.parse(body.toString('utf8')) as { attestations?: unknown };
    if (!Array.isArray(doc.attestations)) {
      return { ok: false, reason: "GitHub's attestation answer has no attestations list" };
    }
    const bundles = doc.attestations
      .map((a: unknown) =>
        typeof a === 'object' && a !== null ? (a as { bundle?: unknown }).bundle : undefined,
      )
      .filter((b): b is object => typeof b === 'object' && b !== null);
    return { ok: true, bundles };
  } catch (err) {
    const why = signal.aborted ? 'timed out' : err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `could not reach GitHub's attestation API: ${why}` };
  }
}

/** The real check: fetch, then verify offline. */
export function attestationChecker(opts: {
  token: string | null;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): CheckAttestation {
  const fetchFn = opts.fetchFn ?? httpFetch;
  const timeoutMs = opts.timeoutMs ?? ATTESTATION_TIMEOUT_MS;
  return async (target) => {
    const fetched = await fetchAttestations(fetchFn, target.sha256, opts.token, timeoutMs);
    if (!fetched.ok) return fetched;
    return verifyAttestations(fetched.bundles, target);
  };
}
