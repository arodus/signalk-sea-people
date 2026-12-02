# Releasing

Version tags publish `@arodus/signalk-sea-people` to npm and create a GitHub Release with
the version's changelog entry, the exact npm tarball, and its SHA-256 checksum.

## One-time setup

The publishing setup follows `signalk-alert-center`:

1. Configure a GitHub environment named `release`, with the desired maintainer
   approval and tag restrictions. Protect `main` and require CI on release PRs.
2. Configure the package's npm trusted publisher:
   GitHub owner `arodus`, repository `signalk-sea-people`, workflow filename
   **`release.yml`**, environment **`release`**. Allow direct `npm publish`.
   The workflow display name is **Release**. The filename must match exactly.
3. Publication uses OIDC with `id-token: write`, without a persistent npm
   publishing token or bootstrap secret.

See [npm's trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/).
The workflow uses Node 22 and npm 11.6.0, matching Alert Center.

## Prepare and publish

1. Create a `release/...` branch and update the version in `package.json` and
   `package-lock.json`. Move the actual changes from `CHANGELOG.md`'s Unreleased
   section into a section for that version and release date. Run `npm ci` and
   `npm run check`.
2. Open a ready-for-review PR and merge after CI passes. Use a Conventional Commit
   PR title.
3. After release authorization, create and push an annotated `vX.Y.Z` tag at the
   merged commit. The tag must match the package version and belong to `main`'s
   history.

The tag starts `.github/workflows/release.yml`. Like Alert Center, its single
`publish` job verifies the latest main push runs for the exact tagged commit
before publishing. Both **CI** (`ci.yml`, including the production-dependency
audit) and **SignalK Plugin CI** (`signalk-ci.yml`) must have succeeded. Pending,
failed, cancelled, skipped, or missing runs block publication.
The release does not rerun the matrix.

**SignalK Plugin CI** uses the same pinned shared workflow and Node versions as
Alert Center: Node 24 on PRs and Node 22/24 on main. SeaPeople retains the shared
Signal K integration tests because it has no separate real-server suite. Both CI
workflows run on PRs and main pushes, and superseded PR runs are cancelled.

After checks and any environment approval, the publishing job validates the tag,
builds a clean checkout, stamps the tarball with the commit as npm `gitHead`, and
preserves the tarball and checksum as workflow artifacts. It publishes stable
versions to `latest` and prereleases such as `0.2.0-beta.1` to `next`.

Before creating the GitHub Release, it verifies the registry's version, commit,
and package integrity, allowing time for npm registry propagation. GitHub release
notes are extracted from the matching version in `CHANGELOG.md`. Missing or empty
entries block publication. Keep the changelog focused on user-facing changes.
Prereleases are marked as such and do not become the latest GitHub release.

## Failed releases

If CI fails, repair it through a PR before releasing the corrected commit. Never
move a tag or reuse a version that has already been published to npm.

If publication succeeds but verification or GitHub Release creation fails, do not
rerun the publishing job blindly: npm versions cannot be published twice. Compare
the registry's `gitHead` and `dist.integrity` with the tagged commit and preserved
artifact, then create the GitHub Release using that same tarball, checksum, and
changelog notes. Do not rebuild a replacement artifact or republish the version.
