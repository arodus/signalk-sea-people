# Changelog

## 0.1.0 - 2026-12-02

- Record passages automatically from Signal K navigation state, with configurable departure and arrival confirmation periods. Keep the same passage open while switching between sailing and motoring, or when navigation state is missing or stale.
- Support continuous and manual tracking, with controls to start, save, discard, and review passages through the plugin API.
- Upload timestamped positions from Signal K Tracks and save completed passages to the SeaPeople logbook privately by default. Configure saved-trip visibility separately from live location sharing.
- Resume queued passages and upload progress after a restart or connection loss. Process multiple offline passages in order and upload each passage's remaining positions before saving it.
- Leave another device's tracking session untouched and preserve remote sessions when the plugin stops or reloads. Pause for review when a save cannot be confirmed or tracking ends in the mobile app.
- Configure synchronization with a cron schedule, defaulting to every ten minutes in the Signal K server's local time.
- Show recording and synchronization status in Signal K, with optional native debug logs for passage boundaries, uploads, retries, and save outcomes. Logs exclude credentials and coordinates.
- Provide dropdowns, descriptive labels, and inline help for plugin settings, plus setup instructions, privacy guidance, and troubleshooting documentation.
- Make the plugin available as `@arodus/signalk-sea-people` in the Signal K App Store, with a SeaPeople icon and configuration screenshot.
