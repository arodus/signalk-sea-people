# Working on Signal K SeaPeople

Use the package name `signalk-sea-people`. Read [the implementation brief](IMPLEMENTATION_BRIEF.md) before changing tracking behavior. Keep the README explicit about which features users can install and use.

## Development workflow

- Check the current branch and working tree before editing. Keep changes focused and preserve unrelated work.
- Use descriptive branch names such as `feature/passage-detection` or `fix/resume-upload`. Write commit and PR titles that describe the actual change.
- Run `npm ci` and `npm run check` before handing off changes. Add mocked API tests as tracking behavior is introduced.

## Implementation guidelines

- Use TypeScript, native Signal K configuration and status reporting. Review the current SeaPeople OpenAPI specification before implementing API calls.
- Inspect the Noforeignland plugin and Signal K Tracks API before choosing position storage. Persist passage boundaries, account ownership and upload progress across restarts.
- Drive automatic tracking from `navigation.state`. Preserve an active passage through stale data and sailing-to-motoring transitions.
- Sync each passage in timestamp order and finish it only after its positions have been processed. Reconcile an uncertain save before retrying. Test multiple offline passages, restart during upload, and completion through the mobile app.
- Leave remote sessions intact on shutdown or reload. Require explicit action for device handover and keep credentials out of logs, fixtures and commits.
