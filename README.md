# Signal K SeaPeople

Send your boat’s recorded track to SeaPeople while underway and save each passage to your logbook on arrival. The default mode follows `navigation.state`. It saves trips privately and preserves the existing live location setting.

## Install the development build

1. Use Node.js 22.13 or newer. In this checkout, run `npm ci` and `npm pack`.
2. In your Signal K configuration directory, run `npm install /absolute/path/to/signalk-sea-people-0.1.0.tgz`. Restart Signal K.
3. Install and enable `@signalk/tracks-plugin` to retain timestamped own-vessel positions. Set the recorder’s sampling and retention periods to cover the passages you expect to sync. For automatic mode, supply `navigation.state` from a source such as `signalk-autostate`.
4. Enable **Signal K SeaPeople** in plugin configuration and enter a personal SeaPeople API key from an account with API tracking enabled. Enabling the plugin with a valid key allows it to start sessions, update the account’s location, and save trips according to the configured mode.

Each setting includes a descriptive label and inline help for tracking modes, privacy, confirmation delays, and the sync schedule.

![SeaPeople settings preview rendered with the Signal K configuration form](./docs/screenshots/configuration.png)

## Tracking modes

| Mode       | Behavior                                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic  | Sailing or motoring confirms a departure. Anchored or moored confirms an arrival. A change of propulsion keeps the same passage open. Drifting or stale state leaves an open passage intact. |
| Continuous | Opens a passage when enabled and keeps it open across navigation states and restarts. After an explicit save or discard, use start to resume.                                                |
| Manual     | Use start to open a passage, then save or discard to finish it.                                                                                                                              |

| Setting                      | Default                   |
| ---------------------------- | ------------------------- |
| Departure confirmation       | 60 seconds                |
| Arrival confirmation         | 10 minutes                |
| Maximum navigation state age | 15 minutes                |
| Synchronization schedule     | `*/10 * * * *`            |
| Saved trip visibility        | Private                   |
| Live location visibility     | Preserve existing setting |

Synchronization runs on the next matching cron tick in the Signal K server’s local time. Use five fields (minute through weekday) or add a leading seconds field. Existing installations using the old seconds interval switch to the ten-minute default until a cron schedule is set. Local track recording continues between sync attempts.

Boundaries use the effective time reported by the state source. During arrival confirmation the uploader stops at the candidate arrival time. If the source backdates an arrival, the saved SeaPeople trip includes any positions already uploaded before that report arrived.

## Offline and restart behavior

Signal K Tracks holds the positions. SQLite stores passage boundaries, account and key associations, and the timestamp of the last acknowledged batch. Local recording continues through internet outages. On reconnect, the plugin verifies the key, uploads each passage’s positions in chronological order, then saves the trip before starting the next. A reload leaves the remote session open. When another device owns it, synchronization waits.

The development build has been tested with a mocked SeaPeople API, including multiple completed offline passages. Whether SeaPeople preserves the intended logbook dates for points recorded before its remote session began still needs live verification. Retention and simplification in Tracks determine how much detail is available for replay. The plugin prefers the in-process Tracks provider and falls back to the local v1 endpoint on older installations. That fallback requires the Signal K server to allow the local read.

## Manual controls and review

These routes are relative to `/plugins/signalk-sea-people`. Use a Signal K admin session for access.

| Request         | Effect                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /status`   | Read the current recording and sync status, latest passage, and first pending passage. Passage timestamps are Unix milliseconds. |
| `POST /start`   | Start or resume recording in manual or continuous mode. Returns the local `passageId`.                                           |
| `POST /save`    | Close the specified passage locally. Synchronization uploads its remaining points and saves it with the configured visibility.   |
| `POST /discard` | Discard the specified passage. An associated remote track is cleared when synchronization runs.                                  |
| `POST /dismiss` | Retire a reviewed passage from the local queue after checking the outcome in SeaPeople.                                          |

Send `{"passageId": 12}` as JSON for save, discard, or dismiss, using the ID from start or status. A successful control request acknowledges the local action. Check status for its remote outcome.

If a save response is lost or the session ends in the mobile app, synchronization pauses for review. SeaPeople reports whether tracking is idle but provides no saved trip ID. Check the logbook and active session before dismissing the local passage. If SeaPeople retained fewer than two positions it cannot save the track and leaves the session open. Dismissal affects only the local queue.

## Diagnostic logging

In Signal K Admin UI, open **Server → Server Log** and enable debug logging for
`signalk-sea-people`. Enable **Remember debug setting** if you want it retained
across server restarts. The plugin uses native `app.debug()` and `app.error()`;
Signal K controls timestamps, filtering and log retention. There is no separate
plugin log file. Debug events are only available while debug logging is enabled;
enabling it later cannot reconstruct earlier activity.

Debug output includes startup/shutdown, changes in recording state and passage
boundaries, passage IDs and phases, upload counts and acknowledged cursors,
remote session checks, save/discard requests and acknowledgements, visibility,
and the next scheduled synchronization. Boundary and cursor timestamps are Unix
milliseconds. API failures and retries, configuration errors and passages needing
review also use the error log, without requiring debug logging. Repeated recording
states and review warnings are suppressed until they change or the plugin restarts.

An upload's `accepted` count can be smaller than its submitted count because
SeaPeople filters or deduplicates points. A save acknowledgement records the API's
idle response, not independent proof of a logbook entry; check the app if a trip is
missing. Logs exclude API keys, account/key identifiers, coordinates, request and
response bodies, and arbitrary external error text. Unknown local failures are
reported with operation context and omitted error details.

## Development

```sh
npm ci
npm run check
```

The checks cover formatting, TypeScript compilation and mocked integration tests. See the [implementation brief](IMPLEMENTATION_BRIEF.md) and [contributor guidelines](AGENTS.md).

## Historical replay probe

Use a dedicated SeaPeople test account with tracking idle and no other device tracking during the test. This probe uploads synthetic positions, which can update the map pin under the account’s existing live-sharing settings. It saves two private logbook trips. Supply the test key as `SEAPEOPLE_TEST_API_KEY` and the expected account UUID as `SEAPEOPLE_TEST_USER_ID` in the environment. Choose a new SQLite filename for a new experiment.

```sh
node --experimental-strip-types scripts/historical-replay.mts ./historical-test.sqlite
```

In the mobile app, check for two separate trips dated yesterday UTC, starting at 08:00 and 14:00, each lasting two minutes. The first track runs east at latitude 15°, the second at 15.05°. Compare the app’s displayed times in its local timezone. Reuse the same database after interruption to preserve progress. An uncertain start or save pauses replay for review.

## License

The plugin code is available under the [MIT License](LICENSE).

The SeaPeople app icon is © SeaPeople, Inc. The MIT license applies only to the plugin code. Icon source: [SeaPeople on Google Play](https://play.google.com/store/apps/details?id=com.seapeopleapp.seapeople).
