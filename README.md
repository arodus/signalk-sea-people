# Signal K SeaPeople

Automatically record your sailing passages in [SeaPeople](https://seapeopleapp.com/) using your boat's Signal K position history. Start tracking when you leave, keep the same passage while sailing or motoring, and save it to your SeaPeople logbook after arrival.

Trips are saved **privately by default**. You can add a title, photos and other details, then publish them from the SeaPeople app.

## What you need

- **SeaPeople Plus and a personal API key** starting with `spk_`. Free SeaPeople accounts do not include API tracking. Patron and certain partner plans also qualify; see the [SeaPeople API requirements](https://dashboard.seapeopleapp.com/api/v1/openapi.json).
- A Signal K server running **Node.js 22.13 or newer**.
- **Signal K Tracks** (`@signalk/tracks-plugin`), installed and recording timestamped positions for your own vessel. Keep enough history to cover your longest passage and expected internet outages.
- For automatic tracking, a source of **`navigation.state`**, such as `signalk-autostate`.
- An internet connection when sending positions to SeaPeople. Signal K Tracks must keep recording locally during an outage.

The API key determines whose SeaPeople account receives the trips. Use a key belonging to the account where you want to keep your logbook.

## Installation and setup

The npm package is published. Signal K App Store discovery and installation still need verification.

1. In Signal K Admin UI, open **Appstore**, find **Signal K SeaPeople** (`@arodus/signalk-sea-people`) and install it. Restart Signal K if prompted.
2. Install and enable **Signal K Tracks**. Confirm that it is recording your vessel's position history, and choose a retention period long enough for offline passages.
3. Open **Plugin Config → Signal K SeaPeople** and enter your personal SeaPeople API key.
4. Choose **automatic** tracking and check that `navigation.state` changes correctly between sailing/motoring and anchored/moored. Choose manual or continuous mode if you do not have a navigation state source.
5. Review **Who can see saved trips** and **Live location sharing when a session starts**. Leave saved trips private unless you want them published automatically. Live sharing is a separate setting; its default preserves your current SeaPeople preference.
6. Enable the plugin and save the configuration. Account verification and synchronization begin on the next scheduled tick, every ten minutes by default.

Each setting includes inline help. Enabling the plugin permits it to start tracking sessions, upload positions and save trips for the API key's account. Finish any existing phone or other-device tracking session before expecting the plugin to start a new one.

![Signal K SeaPeople plugin settings](./docs/screenshots/configuration.png)

## Your first passage

With automatic tracking, sailing or motoring for one minute confirms departure. Anchoring or mooring for ten minutes confirms arrival. These confirmation periods are configurable. Changing from sailing to motoring keeps the same passage open; missing or stale navigation state does not end an open passage.

After arrival, the plugin uploads the remaining positions and requests a save. In SeaPeople, open **your own profile → Logbook** to find the trip. A private save does not publish to the feed. Open the trip to edit its details and share it when ready. See [SeaPeople's guide to saving and posting trips](https://seapeopleapp.com/help-center/live-tracking-and-trip-posting).

Saving is not immediate: starting a remote session, uploading a batch, and saving are separate synchronization steps. Each step waits for a scheduled tick. A queued passage can therefore take several ticks to appear in the logbook, even after the arrival confirmation period has elapsed.

## Tracking modes

| Mode       | Behavior                                                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic  | Follows `navigation.state`: sailing/motoring starts a passage; anchored/moored closes it after confirmation. Drifting or stale state preserves an open passage. |
| Continuous | Opens a passage when enabled and keeps it open regardless of navigation state. After an explicit save or discard, use start to resume.                          |
| Manual     | Starts and finishes passages only through explicit controls.                                                                                                    |

Manual and continuous controls use the [plugin routes below](#manual-controls-and-review); there is no separate control webapp.

## Settings and privacy

| Setting                      | Default                           |
| ---------------------------- | --------------------------------- |
| Departure confirmation       | 60 seconds                        |
| Arrival confirmation         | 10 minutes                        |
| Maximum navigation state age | 15 minutes                        |
| Synchronization schedule     | `*/10 * * * *` (every 10 minutes) |
| Saved trip visibility        | Private                           |
| Live location visibility     | Preserve existing setting         |

**Saved trips:** `private` keeps the save unpublished. The API's `following` setting shares with people you follow; `everyone` makes it public. Both non-private settings publish the saved trip. These are the SeaPeople API's visibility choices, separate from your live location setting.

**Live location:** `preserve` leaves the account's existing preference unchanged. `live` or `hidden` applies that setting when the plugin starts a new session. Choosing private saved trips does not, by itself, hide your live location.

**Schedule:** synchronization uses the Signal K server's local time. Cron expressions use five fields (minute, hour, day of month, month, weekday), optionally preceded by seconds. For example, `*/5 * * * *` runs every five minutes. Local track recording continues between synchronization attempts.

Passage boundaries use the effective timestamps reported by the navigation state source. If that source backdates an arrival, positions already uploaded after that time remain part of the saved SeaPeople trip.

## Offline operation and restarts

Signal K Tracks retains the positions; the plugin stores passage boundaries and upload progress separately. On reconnect, passages are processed in order, and each save waits until that passage's pending positions have been processed. Restarting or disabling the plugin leaves any remote tracking session intact.

Keep Signal K Tracks running and retain enough history for the entire backlog. Positions deleted by retention or removed by simplification cannot be recovered by this plugin. Back up the Signal K settings directory and any separately configured Tracks storage before moving to another server.

**Historical replay limitation:** the dates and track details SeaPeople assigns to positions recorded before the remote session started still need live verification. Check offline passages in the app rather than assuming their dates and geometry are correct.

If another device owns the active SeaPeople session, the plugin waits. It does not take over that session. An uncertain save or a session ended through the mobile app pauses the affected passage for review.

## Troubleshooting

| What you see                            | What to check                                                                                                                            |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| No trip in the feed                     | Private saves are unpublished. Check the API key owner's profile logbook.                                                                |
| No trip in the logbook yet              | Check the plugin's recording/sync status, arrival confirmation, and next scheduled synchronization. A backlog can require several ticks. |
| Waiting for navigation state            | Check that `navigation.state` is present, current, and supplied by a working state source.                                               |
| Waiting for an active SeaPeople session | Finish the existing session in SeaPeople. The plugin will not take it over.                                                              |
| `401 invalid_api_key`                   | Check the key and replace it if revoked. Keep it out of issue reports and screenshots.                                                   |
| `403 feature_unavailable`               | Check that the key owner's Plus or other eligible subscription is active.                                                                |
| `429 rate_limited`                      | Wait for the retry time. The plugin preserves the cooldown across restarts.                                                              |
| Passage requires review                 | Check the logbook and active session in the app before using dismiss. Dismiss does not save or repair a remote trip.                     |
| Fewer than two points                   | Check Tracks recording and retention. SeaPeople also filters positions; a save needs at least two points retained by SeaPeople.          |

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

## License

The plugin code is available under the [MIT License](LICENSE).

The SeaPeople app icon is © SeaPeople, Inc. The MIT license applies only to the plugin code. Icon source: [SeaPeople on Google Play](https://play.google.com/store/apps/details?id=com.seapeopleapp.seapeople).
