# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub: **Security → Report a vulnerability** on this repository (private vulnerability reporting). Do not open a public issue.

Useful to include: the Transcoda version (Settings → About), what an attacker can do, and steps to reproduce. You will get an answer within a few days.

## Supported versions

Fixes go into the newest release only: update to the latest `0.x` release to get them. Security fixes ship as a patch release as soon as they are ready (see [`docs/releasing.md`](docs/releasing.md)).

## Official sources

Transcoda is published only through:

- the container image `ghcr.io/transcoda/transcoda`;
- the plugin SDK `@transcoda/sdk` on npm;
- the GitHub organization [`transcoda`](https://github.com/transcoda) (this repository, [transcoda-plugins](https://github.com/transcoda/transcoda-plugins) with the signed plugin catalog, and [.github](https://github.com/transcoda/.github));
- the website [transcoda.app](https://transcoda.app), built from this repository and deployed only from release tags. It links to the image and the docs but hosts no downloads of its own.

We also hold these names so that nobody else can publish under them. None of them has anything to install:

- `transcoda/transcoda` on Docker Hub: an empty repository that points to GHCR. It never has an image.
- `transcoda` and `transcoda-sdk` on npm: placeholders with only a README. The SDK is `@transcoda/sdk`.

Any other image on Docker Hub or another registry, any npm package under another name or scope, any other domain, and any fork is not ours, even when it carries the name. Report one that pretends to be official through private vulnerability reporting (above).

## Verifying the image

Every image in `ghcr.io/transcoda/transcoda` built by this repository's Docker workflow has a signed build provenance (which commit and workflow built it) and an SBOM, both signed keylessly through Sigstore with the workflow's identity and stored next to the image.

Check a release image with the [GitHub CLI](https://cli.github.com/). Name the workflow that must have signed it and the tag it must have been built from, not only the repository:

```sh
gh attestation verify oci://ghcr.io/transcoda/transcoda:<version> --repo transcoda/transcoda \
  --signer-workflow transcoda/transcoda/.github/workflows/docker.yml \
  --source-ref refs/tags/v<version>
gh attestation verify oci://ghcr.io/transcoda/transcoda:<version> --repo transcoda/transcoda \
  --signer-workflow transcoda/transcoda/.github/workflows/docker.yml \
  --source-ref refs/tags/v<version> --predicate-type https://spdx.dev/Document/v2.3
```

`--repo` alone accepts any workflow in this repository, run from any branch. `--signer-workflow` accepts only the Docker workflow, and `--source-ref` only a build of that release's tag. A `main` build is checked with `--source-ref refs/heads/main`. `--deny-self-hosted-runners` adds nothing today: every image is built on GitHub-hosted runners.

### Pinning by digest

A tag such as `latest` or `0.8` moves to newer builds; a digest names exactly one image. Each GitHub Release names its image's digest (`ghcr.io/transcoda/transcoda@sha256:…`) once the image is built (releases made before this was added don't). To be sure you run exactly the image you checked, verify that digest and use it in your compose file:

```yaml
    image: ghcr.io/transcoda/transcoda@sha256:<digest>
```

The same `gh attestation verify` command works with `oci://ghcr.io/transcoda/transcoda@sha256:<digest>`. A pinned digest gets no updates: change it for each release. A weekly workflow (`verify-image.yml`) checks that `latest` and the newest release's tags still verify this way.

Each GitHub Release also carries the provenance bundle (`transcoda-v<version>.sigstore.json`) and the SBOM (`transcoda-v<version>.spdx.json`) as files. Releases before 0.3.0 have neither. To check the image against the downloaded bundle:

```sh
gh attestation verify oci://ghcr.io/transcoda/transcoda:<version> --repo transcoda/transcoda \
  --bundle transcoda-v<version>.sigstore.json
```

From 0.3.0 on, a release also carries `transcoda-v<version>.intoto.jsonl` (0.3.0 to 0.7.0 got it after release, made from their own `.sigstore.json`): the same signed provenance as in-toto JSON Lines, the signed envelope without the certificate. It is the bundle's `dsseEnvelope`, so `jq -c .dsseEnvelope transcoda-v<version>.sigstore.json` prints the same line, and `jq -r .payload transcoda-v<version>.intoto.jsonl | base64 -d` shows the SLSA provenance statement with the image's digest.

## Known vulnerabilities in the image

[Grype](https://github.com/anchore/grype) scans every build of `main`, then scans `main` and the latest release again every week, so vulnerabilities published after a build are found too. Vulnerabilities that have a fix show up in the repository's code scanning alerts. Most come from the base image and are fixed when it updates.

## Scope

In scope:

- The server, the web UI and the Docker image in this repository.
- Anything that lets someone without an account read or change data, run commands, or reach files outside the configured libraries.
- Anything that lets a workflow, plugin or API call delete or overwrite media without the safety checks (verify, recycle folder, dry run).
- The plugin sandbox, the catalog signature checks and the blocklist check.

The official plugins and the signed catalog live in [transcoda-plugins](https://github.com/transcoda/transcoda-plugins); report problems with them there (reports here are forwarded too).

Plugins are trusted code: the sandbox protects against accidents, not against a plugin written to do harm. What it does and doesn't do is in [`docs/plugin-sdk.md`](docs/plugin-sdk.md#what-the-sandbox-does-and-does-not-do). The threat model behind it, with what each boundary protects and what is left, is [`docs/dev/plugins-threat-model.md`](docs/dev/plugins-threat-model.md).
