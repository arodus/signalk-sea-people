# Changelog

## 0.1.0 - 2026-12-02

### Added

- Publish npm releases from version tags only after Signal K integration tests, platform tests, formatting, compilation, and a production-dependency audit pass.
- Include the release commit in the npm package and verify the published version, commit, and package integrity before creating the GitHub Release. Attach the exact npm tarball and its SHA-256 checksum to the release.
- Test release packaging, manifest restoration after packaging errors, and published-package verification, including Windows path handling and registry propagation retries.

### Changed

- Maintain actual changes in this changelog, including changes committed without a pull request, and document changelog updates during release preparation.
- Update release instructions to use the automated publication workflow and the scoped npm package name.

## 0.0.0 - 2026-12-02

### Added

- Record passages automatically from `navigation.state`, with configurable departure and arrival confirmation periods. Keep the same passage open through sailing-to-motoring transitions and missing or stale navigation state.
- Support continuous and manual tracking, with plugin routes to inspect status, start, save, discard, and dismiss reviewed passages.
- Upload timestamped positions from Signal K Tracks in passage order and save completed trips to the SeaPeople logbook privately by default. Configure saved-trip visibility separately from live location sharing.
- Persist passage boundaries, account ownership, upload progress, and rate-limit cooldowns across restarts. Replay multiple offline passages when connectivity returns, processing each passage's remaining positions before saving it.
- Pause passages for review when a save cannot be confirmed or tracking ends in the mobile app. Leave another device's session untouched and preserve remote sessions when the plugin stops or reloads.
- Schedule synchronization with a configurable cron expression, defaulting to every ten minutes in the Signal K server's local time.
- Report recording and synchronization status through Signal K, with native debug and error logs for passage boundaries, uploads, retries, and save outcomes. Exclude credentials, coordinates, and request/response bodies from logs.
- Include a Signal K App Store icon and configuration screenshot, plus setup instructions, privacy guidance, troubleshooting, and manual-control documentation.
- Add mocked API and passage-replay tests and Signal K integration checks across supported Node.js versions and operating systems.
- Generate GitHub release notes from merged pull requests, grouped by labels assigned from Conventional Commit titles.

### Changed

- Use dropdowns for tracking mode and visibility settings, and add descriptive labels and inline help to plugin configuration.
- Name the npm package `@arodus/signalk-sea-people`, while retaining `signalk-sea-people` as the internal plugin ID and route prefix.
