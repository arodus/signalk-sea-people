# Development and release checks

## Local checks

```sh
npm ci
npm run check
```

The checks cover formatting, TypeScript compilation and mocked integration tests. See the [implementation brief](../IMPLEMENTATION_BRIEF.md) and [contributor guidelines](../AGENTS.md).

## Historical replay probe

Use a dedicated SeaPeople test account with tracking idle and no other device tracking during the test. This probe uploads synthetic positions, which can update the map pin under the account’s existing live-sharing settings. It saves two private logbook trips. Supply the test key as `SEAPEOPLE_TEST_API_KEY` and the expected account UUID as `SEAPEOPLE_TEST_USER_ID` in the environment. Choose a new SQLite filename for a new experiment.

```sh
node --experimental-strip-types scripts/historical-replay.mts ./historical-test.sqlite
```

In the mobile app, check for two separate trips dated yesterday UTC, starting at 08:00 and 14:00, each lasting two minutes. The first track runs east at latitude 15°, the second at 15.05°. Compare the app’s displayed times in its local timezone. Reuse the same database after interruption to preserve progress. An uncertain start or save pauses replay for review.

## Before the first release

- Merge the native logging change and the user-facing README update, then run CI on the final release commit.
- Run a short real passage and verify its dates, geometry and private visibility in the key owner's logbook. A locally saved flag or HTTP success alone does not establish that the entry exists.
- Verify two passages recorded offline become distinct, correctly dated trips when replayed. Include a restart during upload and completion through the mobile app. The probe above creates real synthetic trips and requires a dedicated test account; mocked tests do not replace this check.
- Confirm that one synchronization step per cron tick and the ten-minute default are acceptable for initial users. Do not promise immediate saves or a fixed backlog completion time.
- Build the npm tarball and inspect its contents. Test installation in a clean Signal K environment with a supported Node version and Signal K Tracks.
- Finalize the version, publish the package to npm, and push the matching version tag to generate the GitHub release notes from merged PRs. Confirm App Store discovery and installation after publication. Remove the README's pending-publication sentence when the package is available.
- Check that the settings help and screenshots match the published version. Publishing, merging and deployment require explicit authorization.

## npm package

The npm package is `@arodus/signalk-sea-people`; the internal plugin ID and API route prefix remain `signalk-sea-people`. The package sets `publishConfig.access` to `public` for scoped publication.

For the initial `0.0.0` publication, sign in with `npm login`, run the local checks above, and inspect `npm publish --dry-run --tag stage`. When publication is authorized, run `npm publish --tag stage`. The `stage` distribution tag is public and does not mark the version as `latest`. Verify it with `npm view @arodus/signalk-sea-people@stage version`.

## Generated release notes

Maintain the actual changes in `CHANGELOG.md`, adding entries under Unreleased as work lands. Describe user-visible features, fixes, and relevant maintenance rather than linking to release notes alone. During release preparation, move those entries into a section for the version and release date. Include changes committed directly as well as work merged through pull requests.

The `Release notes` workflow runs on a pushed `v` version tag, such as `v0.1.0`. It checks that the tag matches `package.json`, that its commit is included in `main`, and that `npm ci` and `npm run check` succeed. It then uses GitHub's built-in release-note generator, which lists merged PRs since the previous release, contributors, and a comparison link when a previous release exists. The first release does not need a previous tag.

`.github/release.yml` groups the PRs by the existing labels: Features (`feature`), Fixes (`fix`), Documentation (`doc`), Maintenance (`chore`, `test`, `refactor`, `other`), and a catch-all for anything else. The title-label workflow assigns these labels from Conventional Commit PR titles. Write PR titles for users who have not read the conversation.

This follows the [Signal K plugin release convention](https://github.com/SignalK/signalk-server/blob/master/docs/develop/plugins/release.md). GitHub Releases are the source consumed by the Signal K App Store; the maintained `CHANGELOG.md` also ships in the npm package.

Before pushing a release tag, review the merged PR titles and labels, confirm CI on the intended commit, and obtain release authorization. Pushing the tag creates a public GitHub release. Prerelease versions such as `v0.2.0-beta.1` are marked as prereleases and do not become latest. npm publication is a separate step; this workflow does not publish packages or deploy the plugin. An existing release is not overwritten on a rerun.

For a preview without publishing, use GitHub's **Generate release notes** button while preparing a release, then leave without saving or publishing it. Review the initial release notes carefully: work committed directly rather than through a merged PR is not represented as a PR entry.
