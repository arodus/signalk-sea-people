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

## Before release

- Run CI on the final release commit.
- Run a short real passage and verify its dates, geometry and private visibility in the key owner's logbook. A locally saved flag or HTTP success alone does not establish that the entry exists.
- Verify two passages recorded offline become distinct, correctly dated trips when replayed. Include a restart during upload and completion through the mobile app. The probe above creates real synthetic trips and requires a dedicated test account; mocked tests do not replace this check.
- Confirm that one synchronization step per cron tick and the ten-minute default are acceptable for initial users. Do not promise immediate saves or a fixed backlog completion time.
- Build the npm tarball and inspect its contents. Test installation in a clean Signal K environment with a supported Node version and Signal K Tracks.
- Finalize the version and changelog, then follow [the release procedure](RELEASING.md). The matching version tag triggers checks, npm publication, and GitHub Release creation. Confirm App Store discovery and installation after publication.
- Check that the settings help and screenshots match the published version. Publishing, merging and deployment require explicit authorization.

## npm package

The npm package is `@arodus/signalk-sea-people`; the internal plugin ID and API route prefix remain `signalk-sea-people`. The package sets `publishConfig.access` to `public` for scoped publication.

Releases use the version-tag workflow described in [Releasing](RELEASING.md), including the required trusted-publisher setup. Inspect the built tarball locally before requesting release authorization.

## Release notes

Maintain user-facing changes in `CHANGELOG.md`, adding entries under Unreleased as work lands. During release preparation, move those entries into a section for the version and release date. Include features and fixes regardless of whether they landed through a pull request; omit internal CI and build maintenance.

The `Release` workflow (`release.yml`) runs on a pushed version tag such as `v0.1.0`. It verifies successful main CI and the production-dependency audit for that exact commit, checks that the tag matches `package.json` and belongs to `main`, and publishes and verifies the npm package through the trusted publisher. GitHub Release notes come from the matching changelog section, not the list of merged PRs.

Preview the notes without publishing:

```sh
node scripts/release-notes.mjs v0.1.0
```

GitHub Releases supply release notes to the Signal K App Store, and `CHANGELOG.md` also ships in the npm package. Before pushing a release tag, confirm CI on the intended commit and obtain release authorization. Pushing the tag triggers npm publication and GitHub Release creation. Prereleases use npm's `next` tag and do not become the latest GitHub release. The workflow does not deploy the plugin to a Signal K server. Follow [the failed-release procedure](RELEASING.md#failed-releases) if publication succeeds but a later step fails.
