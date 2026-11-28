# Signal K SeaPeople

`signalk-sea-people` is a planned TypeScript plugin that turns passages recorded by Signal K into individual trips in your SeaPeople logbook. This repository contains a SQLite passage queue and a replay worker for completed passages. The plugin is not yet installable.

## Planned tracking modes

| Mode                | When a trip starts and ends                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic (default) | Start on confirmed sailing or motoring. Keep one trip when switching between them. Save after the boat stays anchored or moored for the configured period. |
| Continuous          | Keep a single track open across passages until you finish it.                                                                                              |
| Manual              | Start tracking explicitly, then choose whether to save or discard the trip.                                                                                |

The planned default is to save trips privately so you can add notes or photos before sharing. Live location visibility will follow your existing SeaPeople setting unless explicitly configured.

## Offline recording

The replay worker reads timestamped own-vessel positions from the local Signal K Tracks API. Enable `@signalk/tracks-plugin` to record positions. SQLite stores passage boundaries, ownership and upload progress. Older tracks may have fewer points after simplification. A completed passage with fewer than two available positions pauses for review before a SeaPeople session starts. The main open question is whether SeaPeople accepts positions recorded before a remote session started. Replaying trips completed entirely offline depends on verifying that behavior.

## Development

With Node.js 22.13 or newer and npm installed, run:

```sh
npm ci
npm run check
```

The check validates formatting and runs the mocked replay tests. See the [implementation brief](IMPLEMENTATION_BRIEF.md) for the proposed defaults, API references and unresolved questions, and [AGENTS.md](AGENTS.md) for contribution guidelines.

## Historical replay probe

Use a dedicated SeaPeople test account with tracking idle and no other device tracking during the test. This probe uploads synthetic positions, which can update the map pin under the account’s existing live-sharing settings. It saves two private logbook trips. Supply the test key as `SEAPEOPLE_TEST_API_KEY` and the expected account UUID as `SEAPEOPLE_TEST_USER_ID` in the environment. Choose a new SQLite filename for a new experiment.

```sh
node --experimental-strip-types scripts/historical-replay.mts ./historical-test.sqlite
```

In the mobile app, check for two separate trips dated yesterday UTC, starting at 08:00 and 14:00, each lasting two minutes. The first track runs east at latitude 15°, the second at 15.05°. Compare the app’s displayed times in its local timezone. Reuse the same database after interruption to preserve progress. An uncertain start or save pauses replay for review.
