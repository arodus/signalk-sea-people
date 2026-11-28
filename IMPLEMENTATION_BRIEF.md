# Implement Signal K SeaPeople Plugin

## Objective

Develop a new TypeScript Signal K plugin, `signalk-sea-people`, for automatic passage tracking and logbook creation in SeaPeople.

Use the existing Signal K Noforeignland plugin as an architectural reference, particularly for persistent track recording, offline synchronization and integration with `@signalk/tracks-plugin`.

Unlike Noforeignland, SeaPeople is primarily focused on tracking individual passages rather than continuously tracking a vessel's location.

## References

- SeaPeople OpenAPI specification: https://dashboard.seapeopleapp.com/api/v1/openapi.json
- Existing Signal K Noforeignland plugin
- Signal K Tracks API and `@signalk/tracks-plugin`
- Signal K navigation state and `signalk-autostate`

Fetch and review the latest API specification before implementation. It was recently updated following direct communication with the SeaPeople developer.

## Confirmed API capabilities

- Personal Bearer API key starting with `spk_`.
- Authentication and account validation via `/api/v1/me`.
- Exclusive tracking session ownership.
- Sessions do not expire due to inactivity.
- Sessions can remain active for months.
- Batch position uploads with original timestamps.
- Server-side GPS spike filtering, deduplication and track simplification.
- Users can finish and save an API-owned tracking session through the SeaPeople mobile app.
- The developer has just added support for saving trips through the stop endpoint.

### API endpoints

| Method | Endpoint                      |
| ------ | ----------------------------- |
| GET    | `/api/v1/me`                  |
| GET    | `/api/v1/tracking`            |
| POST   | `/api/v1/tracking/start`      |
| POST   | `/api/v1/tracking/stop`       |
| POST   | `/api/v1/tracking/visibility` |
| POST   | `/api/v1/positions`           |

The updated stop endpoint supports:

- `action`: `save` or `discard`
- `visibility`: `private`, `following` or `everyone`

The supplied SeaPeople Tracking API 1.0.0 schema confirms that the default stop action is discard. Send an explicit save action. The success response contains only idle status, including when the account was already idle. Saving requires at least two stored points. A 409 `not_enough_points` leaves the track active.

### Signal K data mapping

| API field | Signal K source                   | Conversion              |
| --------- | --------------------------------- | ----------------------- |
| `t`       | Position timestamp                | ISO 8601                |
| `lat`     | `navigation.position.latitude`    | None                    |
| `lon`     | `navigation.position.longitude`   | None                    |
| `sog`     | `navigation.speedOverGround`      | None, m/s               |
| `cog`     | `navigation.courseOverGroundTrue` | Radians to degrees true |

### API limits

- 1,000 positions per request.
- 1,200 positions per minute.
- 100,000 positions per day.
- 120 requests per minute.
- Respect HTTP 429 and `Retry-After`.

## Functional requirements

### 1. Tracking modes

Support three tracking modes:

**Automatic (default)**

Use `navigation.state` to automatically start and finish individual passages.

- `sailing`: Start or continue tracking.
- `motoring`: Start or continue tracking.
- `anchored`: Finish and save after a configurable confirmation period.
- `moored`: Finish and save after a configurable confirmation period.
- `drifting`: Continue an existing passage.
- Unknown, unavailable or stale state: Preserve the existing session.

Switching between sailing and motoring must not create separate trips.

Use the existing navigation state rather than implementing an independent vessel state detection algorithm.

**Continuous**

Maintain a single tracking session indefinitely, similar to the Noforeignland plugin. Do not automatically finish passages.

**Manual**

Allow explicit start, stop, save and discard operations. A dedicated webapp is not required for the initial release.

### 2. Persistent local tracking

Signal K must be the source of truth for recorded positions.

Recording must work independently of internet connectivity and SeaPeople availability.

Persist individual passages, their positions, synchronization progress and lifecycle state across:

- Internet outages.
- Signal K restarts.
- Plugin restarts and upgrades.
- Device shutdowns.
- Multiple passages completed while offline.

Use `@signalk/tracks-plugin` as the position source for passage replay. Historical replay uses the timestamped positions retained after simplification.

Use separate persistent storage for passage boundaries, remote session association and synchronization state where necessary.

### 3. Offline synchronization

Support the following scenarios:

- Depart while online or offline.
- Lose connectivity during a passage.
- Arrive while offline.
- Complete multiple passages while offline.
- Reconnect and synchronize completed passages sequentially.

Always upload positions in chronological order.

Do not finish a remote passage until all its pending positions have been successfully processed by SeaPeople.

Never silently merge multiple locally recorded passages into one remote trip.

Historical uploads from before the remote session was created have not yet been fully tested by the SeaPeople developer. Treat this as an integration uncertainty and validate the behaviour before claiming full offline passage synchronization support.

### 4. Session management

- Check remote session status on startup.
- Resume an existing session owned by the configured API key where appropriate.
- Never take over another device's session automatically.
- Handle `409 tracking_on_other_device` and `409 not_tracking`.
- Never call the destructive stop operation during plugin shutdown, restart or configuration reload.
- Detect when a user saves or ends a trip through the mobile app.
- Prevent unintended session recreation after manual completion.
- Associate pending uploads with the correct account and passage.
- Do not automatically replay old positions into a different session.

Device handover does not preserve the existing track. Users must save their current passage before switching tracking devices if they want to preserve it.

### 5. Trip visibility

Support configurable saved-trip visibility:

- `private` (default)
- `following`
- `everyone`

Private trips can subsequently be enriched with descriptions, photographs and other details before publication.

Live location visibility is a separate setting. Respect the user's existing SeaPeople visibility by default and only change it when explicitly configured.

Do not confuse saved-trip visibility with live tracking visibility.

### 6. Upload behaviour

Proposed defaults:

| Setting                     | Default    |
| --------------------------- | ---------- |
| Position recording interval | 30 seconds |
| Upload interval             | 60 seconds |
| Departure confirmation      | 60 seconds |
| Arrival confirmation        | 10 minutes |
| Maximum GPS data age        | 30 seconds |
| HTTP timeout                | 15 seconds |
| Maximum batch size          | 1,000      |
| Saved trip visibility       | Private    |

Retain positions recorded during departure confirmation to avoid losing the beginning of a passage.

Use the original GPS timestamps, not upload timestamps.

SeaPeople already handles GPS spikes, stationary positions, deduplication and track simplification. Avoid unnecessarily duplicating these algorithms.

An HTTP 200 upload response containing `accepted: 0` is not necessarily a failure. The accepted count represents positions added to the track line, excluding duplicates and filtered positions.

### 7. Error handling

Implement:

- Exponential backoff for network and server errors.
- Rate-limit handling.
- Input validation.
- Authentication and subscription error reporting.
- Session conflict handling.
- Persistent synchronization progress.
- Protection against concurrent uploads.
- Safe handling of ambiguous request outcomes.

Pay particular attention to retrying a save operation after a network timeout. Do not risk duplicate logbook entries or accidentally stopping a subsequent session.

### 8. Signal K integration

Use native Signal K plugin configuration and status reporting.

Consider exposing operational data for:

- Tracking status.
- API connectivity.
- Active passage.
- Pending positions.
- Pending completed passages.
- Last successful upload.
- Remote session ownership.
- Synchronization errors.

Provide appropriate metadata for any custom Signal K paths.

This should allow monitoring through other Signal K applications, including Alert Center, without implementing a separate notification system.

## Confirmed information from the SeaPeople developer

- The intended boat integration is automatic trip tracking, not permanent vessel location publishing.
- SeaPeople associates positions with people rather than boats.
- Continuous tracking is supported, but saving after months of continuous tracking creates one large logbook entry.
- Automatic passage detection and saving via Signal K is an intended use case.
- Devices are responsible for recording and retaining positions while offline.
- Historical, out-of-order uploads are not fully tested.
- Environmental statistics such as wind, waves and weather are not currently supported.
- A standalone position update endpoint is not currently a priority.

## Remaining API uncertainties

Investigate or clarify:

1. Whether historical positions preceding `trackingSince` are accepted correctly.
2. Whether the service enforces duration or distance requirements beyond the documented two-point minimum.
3. Whether timestamp deduplication remains reliable after track simplification.

The supplied API exposes neither a trip ID in the stop response nor a logbook query. When an associated session becomes idle, its status cannot distinguish a saved trip from a discarded one. Resolve an uncertain save in the app before retiring the local passage.

Do not make undocumented assumptions that could result in lost or duplicated trips.

## Implementation guidelines

- TypeScript.
- Minimal runtime dependencies.
- Native `fetch` where appropriate.
- Native Signal K plugin configuration.
- Reuse existing Signal K infrastructure wherever sensible.
- Keep API communication, passage detection, persistence and synchronization separated.
- Add comprehensive unit and integration tests using a mocked SeaPeople API.
- Include README, AGENTS.md, changelog and CI.
- Never log API keys.
- Avoid unnecessary complexity or duplicated functionality.

## Out of scope for v0.1.0

- Dedicated React webapp.
- Automatic photographs or social trip updates.
- Environmental passage statistics.
- Wind, wave and weather uploads.
- Standalone vessel position publishing.
- Automatic tracking device handover.
- Custom track visualization.

## Initial task

First review the latest SeaPeople API specification, the Noforeignland plugin and the Signal K Tracks API.

Determine whether existing track recording and persistence infrastructure can be reused. Produce a concrete implementation plan, identify unresolved API edge cases and then implement the plugin.

The primary goal is a reliable, set-and-forget integration that automatically fills the user's SeaPeople logbook with individual sailing passages, including robust offline recording and synchronization.
