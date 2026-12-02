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
- Finalize the version and changelog, publish the package to npm, and create the matching Git tag and GitHub release. Confirm App Store discovery and installation after publication. Remove the README's pending-publication sentence when the package is available.
- Check that the settings help and screenshots match the published version. Publishing, merging and deployment require explicit authorization.
