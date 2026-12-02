# Releasing

Version tags publish `@arodus/signalk-sea-people` to npm and create a GitHub Release with
generated notes, the exact npm tarball, and its SHA-256 checksum.

## One-time setup

The publishing setup follows `signalk-alert-center`:

1. Configure a GitHub environment named `release`, with the desired maintainer
   approval and tag restrictions. Protect `main` and require CI on release PRs.
2. For the first publication of a new npm package, add a narrowly scoped granular
   npm token capable of creating the public package as the `NPM_BOOTSTRAP_TOKEN`
   secret in that environment.
3. After the first publication, configure the package's npm trusted publisher:
   GitHub owner `arodus`, repository `signalk-sea-people`, workflow filename
   **`release-notes.yml`**, environment **`release`**. Allow direct `npm publish`.
   The workflow display name is Release; its filename remains unchanged.
4. Delete the bootstrap secret and revoke its token. Later publications use OIDC
   with `id-token: write`, without a persistent npm publishing token.

See [npm's trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/).
The workflow uses Node 24 and npm 11.6.0, matching Alert Center's pinned npm version.

## Prepare and publish

1. Create a `release/...` branch and update the version in `package.json` and
   `package-lock.json`. Move the actual changes from `CHANGELOG.md`'s Unreleased
   section into a section for that version and release date. Run `npm ci` and
   `npm run check`.
2. Open a ready-for-review PR and merge after CI passes. Use Conventional Commit
   PR titles so the automatic labels put changes in the right release-note section.
3. After release authorization, create and push an annotated `vX.Y.Z` tag at the
   merged commit. The tag must match the package version and belong to `main`'s
   history.

The tag starts `.github/workflows/release-notes.yml`. Its `checks` job calls
`signalk-ci.yml` from the same commit, including the Signal K integration tests,
platform tests, formatting, build, and production dependency audit. The publishing
job uses `needs: checks`: it waits for all checks to succeed, and is skipped if any
fail or are cancelled. Unlike Alert Center's lookup of existing main CI, this runs
CI on the tagged commit within the release workflow. The standalone CI workflow
still runs on branch pushes, PRs, and manual dispatch, but not separately on tags.

After checks and any environment approval, the publishing job validates the tag,
builds a clean checkout, stamps the tarball with the commit as npm `gitHead`, and
preserves the tarball and checksum as workflow artifacts. It publishes stable
versions to `latest` and prereleases such as `0.2.0-beta.1` to `next`.

Before creating the GitHub Release, it verifies the registry's version, commit,
and package integrity, allowing time for npm registry propagation. GitHub release
notes are generated from merged PRs using `.github/release.yml`; `CHANGELOG.md`
contains the actual changes for each version, including work committed without a
PR. Prereleases are marked as such and do not become the latest GitHub release.

## Failed releases

If CI fails, repair it through a PR before releasing the corrected commit. Never
move a tag or reuse a version that has already been published to npm.

If publication succeeds but verification or GitHub Release creation fails, do not
rerun the publishing job blindly: npm versions cannot be published twice. Compare
the registry's `gitHead` and `dist.integrity` with the tagged commit and preserved
artifact, then create the GitHub Release using that same tarball, checksum, and
generated notes. Do not rebuild a replacement artifact or republish the version.
