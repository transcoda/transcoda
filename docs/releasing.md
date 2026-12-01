# Releasing Transcoda

How Transcoda gets version numbers, when releases happen and how a maintainer cuts one.

## Version numbers

Transcoda uses [semantic versioning](https://semver.org): `MAJOR.MINOR.PATCH`. The first release is `0.1.0`.

While the version starts with `0.`:

- **Minor** (`0.2.0`, `0.3.0`): new features, and any change you might have to act on. Every change that needs action from you is listed under **Breaking** in the release notes, with what to do.
- **Patch** (`0.2.1`): fixes only. A patch release never needs action from you.

`1.0.0` comes once the workflow format, the REST API and the plugin API are stable enough to promise that a minor release never breaks them. From then on, breaking changes only come in a new major version.

The plugin SDK (`packages/sdk`) and each official plugin in [transcoda-plugins](https://github.com/transcoda/transcoda-plugins) have their own version numbers.

## Docker image tags

| Tag | What it is |
| --- | --- |
| `latest` | The release with the highest version. A patch of an older line (`0.2.1` after `0.3.0`) never moves it. |
| `0.2` | The newest `0.2.x` release: fixes arrive, features don't. |
| `0.2.1` | Exactly that release. Never changes. |
| `main` | The newest build of the main branch. Unreleased; for testing. |

A pre-release tag (`v0.3.0-rc.1`) publishes only its own version tag, never `latest` or `0.3`. The same rule picks the GitHub Release shown as **Latest**: only the release with the highest plain `v<x>.<y>.<z>` tag.

Every pushed image (releases and `main`) gets a signed build provenance and an SBOM attestation, stored in GHCR next to it; on a release tag the Docker workflow also attaches both to the GitHub Release (`transcoda-v<version>.sigstore.json`, the same provenance as `transcoda-v<version>.intoto.jsonl`, and `transcoda-v<version>.spdx.json`). The Docker workflow also adds the image's digest to the release notes, with the command that verifies it. All of this happens while the release is still a draft; GitHub Releases are immutable once published, so their files and tag never change afterwards (only the title and notes stay editable). How to check them is in [`SECURITY.md`](../SECURITY.md#verifying-the-image).

## Schedule

- **A minor release every four weeks**, from whatever is merged and ready. A feature that isn't ready waits for the next one; a release doesn't wait for a feature.
- **Patch releases when a fix matters**: a bug that loses data or stops jobs, a broken upgrade, a regression. No fixed date.
- **Security fixes as soon as they are ready**, as a patch release (see [SECURITY.md](../SECURITY.md)).

## Milestones

Each upcoming minor release has a GitHub milestone named after its version (`0.2.0`) with its planned date. Issues and pull requests meant for that release go into it, so the milestone shows what is left. At release time, anything still open moves to the next milestone. Patch releases don't get a milestone.

## Cutting a release

You need maintainer rights. Every step except the tag runs through a normal pull request.

1. **Check the milestone.** Move anything still open to the next milestone.
2. **Update the README screenshots:** run `pnpm screenshots` (Docker), look at each changed image in `docs/images/`, and commit the changed ones in a pull request ([testing.md](dev/testing.md#readme-screenshots)).
3. **For a minor or major release, write the highlights** (optional): a few paragraphs and screenshots in `.changes/highlights.md` and `.changes/images/`, added in the release pull request or earlier. They open the release notes on GitHub. How to write them is in [`.changes/README.md`](../.changes/README.md#highlights-for-a-minor-or-major-release). `pnpm screenshots --highlights` also takes the release's highlight screenshots into `.changes/images/`, compressed: add the release's list at the top of `HIGHLIGHTS` in `scripts/screenshots/highlights.ts` ([testing.md](dev/testing.md#readme-screenshots)).
4. **Make the release branch** from an up-to-date `main`. Any branch name works except `release/*` (the `main` ruleset covers `release/*` too, so a new one can't be pushed); the release is tagged on `main` after the merge, so the name doesn't matter:

   ```sh
   git switch -c <your-name>/release-0.2.0 origin/main
   pnpm release 0.2.0 --dry-run   # preview, changes nothing
   pnpm release 0.2.0
   ```

   This turns the notes in `.changes/` into a `CHANGELOG.md` section and the in-app "What's new" list (`apps/server/src/changelog.json`), puts any highlights at the top of a minor or major release's section with their screenshots in `docs/releases/<version>/`, deletes the notes, and sets the version in the app's `package.json` files. It refuses a version that isn't newer than the current one. Details in [`.changes/README.md`](../.changes/README.md).

5. **Open the release pull request** titled `Release: 0.2.0`, with the `no user-facing change` label (the notes it removes are the release). Check `CHANGELOG.md` reads well and its screenshots show, then squash-merge it.
6. **Tag the merge commit** on `main` and push the tag:

   ```sh
   git fetch origin
   git tag -a v0.2.0 -m "Transcoda 0.2.0" origin/main
   git push origin v0.2.0
   ```

7. **Watch the workflows.** `release.yml` checks that the tag matches the version in `apps/server/package.json` and is on `main` (or is a patch of an older release, below), then creates the GitHub Release as a **draft** with the `CHANGELOG.md` section, its screenshots linked to the tagged files. `docker.yml` builds and pushes the image tags above for amd64 and arm64, attaches the provenance and SBOM to the draft, adds the image digest to its notes, and publishes it once the image passed its sandbox and hardening checks. It marks the release (and the image) latest only when its tag is the highest release tag. Don't publish the draft by hand: a published release is immutable, and a file added later can't go on it. If a check fails, the draft stays unpublished: re-run the failed job if it was a flake, otherwise delete the draft and cut the next patch.
8. **Close the milestone** and create the next one, four weeks out.

A patch release is the same, from `main`. If `main` already has features meant for the next minor release, cut the patch from the line's newest release tag instead. Its tag is not on `main`, so the release check accepts it only as a patch: `v<x>.<y>.<z>` with `z` at least 1, built on top of the newest earlier `v<x>.<y>.*` tag (so `v0.2.2` must contain `v0.2.1`). No branch is needed for the check; the tag carries the commit.

```sh
git fetch origin --tags
git switch -c <your-name>/release-0.2.1 v0.2.0
git cherry-pick -x <fix commits from main>
pnpm release 0.2.1
pnpm check                     # no CI runs on this branch: check it here (and pnpm e2e:docker for UI fixes)
git commit -am "Release: 0.2.1"
git push origin HEAD           # for the record; not a release/* name
git tag -a v0.2.1 -m "Transcoda 0.2.1" HEAD
git push origin v0.2.1
```

The workflows that run are the tagged commit's own copies, so the patch line needs this check: a patch cut from a tag older than `v0.10.0` must also cherry-pick the commits of #384 (this check) and #373 (the draft-first release, without which an older `docker.yml` can't attach its files to an immutable release) before tagging. A patch cut from a tag older than `v0.11.0` must also cherry-pick the fix for #382 (`scripts/release-latest.ts` and its use in `docker.yml`); without it, the patch would take the `latest` image tag and GitHub's Latest badge from the newer line. Then copy the new `CHANGELOG.md` section and `changelog.json` entry to `main` in a pull request.

## Releasing the plugin SDK

`@transcoda/sdk` is published to npm on its own version (`packages/sdk/package.json`), independent of the app. Follow its compatibility rules in [`packages/sdk/README.md`](../packages/sdk/README.md): additive changes are a minor, a changed hook signature or context field is a major.

1. **Bump the version** in `packages/sdk/package.json` (and the version named in `packages/sdk/README.md` and `docs/plugin-sdk.md`) in a pull request, and merge it.
2. **Tag the merge commit** on `main` and push the tag:

   ```sh
   git fetch origin
   git tag -a sdk-v1.1.0 -m "@transcoda/sdk 1.1.0" origin/main
   git push origin sdk-v1.1.0
   ```

3. **Approve the run.** `sdk-publish.yml` first checks that the tag matches the package version and is on `main`, runs the type check and the SDK tests, and builds and packs the package (`@transcoda/shared` is inlined, `zod` stays a dependency). Then its `publish` job waits for approval in the `npm` environment and publishes that tarball with provenance; it installs nothing itself. It needs no npm token: npm trusts this workflow through trusted publishing (configured on npmjs.com for the `@transcoda/sdk` package: repository `transcoda/transcoda`, workflow `sdk-publish.yml`, environment `npm`).

To check the package before a release: `pnpm --filter @transcoda/sdk build && pnpm --filter @transcoda/sdk pack`.

Release tags are protected: once pushed, a tag can't be moved or deleted. Published releases are immutable: their files can't be changed or added to either. If a release is broken, cut the next patch version; never re-tag.
