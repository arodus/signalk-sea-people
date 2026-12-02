# Working on Signal K SeaPeople

Use the npm package name `@arodus/signalk-sea-people`. Keep the internal plugin ID `signalk-sea-people`. Read [the implementation brief](IMPLEMENTATION_BRIEF.md) before changing tracking behavior. Keep the README explicit about which features users can install and use.

## Development workflow

- Run `npm ci` and `npm run check` before handing off changes. Add mocked API tests as tracking behavior is introduced.

## Branches, commits, and pull requests

Apply these rules whether you use local Git, `gh`, or the GitHub API.

- Before editing, check the repository root, current branch, working-tree changes,
  and any existing branch or PR for the task. Continue existing work on its branch.
  For new work, create a focused branch from the intended base before editing.
  If the checkout contains unrelated work, use a separate worktree.
- Name new branches `<purpose>/<short-kebab-case-description>`. An issue number
  is optional, for example `fix/resume-upload`. Use an exact branch name
  supplied by the user as given. Assistant-branded prefixes such as `codex/`
  and `agent/` require an explicit request.
- Choose the branch prefix by purpose:
  - `feature/` for new functionality and `fix/` for bug fixes.
  - `refactor/`, `docs/`, `test/`, or `perf/` for changes of that kind.
  - `ci/` for workflows, `build/` for packaging, and `chore/` for maintenance.
  - `release/` for release preparation and `hotfix/` for explicitly urgent
    production fixes.
- Use Conventional Commit titles: `type: summary` or `type(scope): summary`.
  Use `feat:` for a `feature/` branch. For example, a fix on
  `fix/passage-upload` could use the commit title
  `fix: resume passage uploads after reconnect`.
- Give issues and PRs Conventional Commit titles with a nonempty summary.
  GitHub applies the Signal K type label from the title (for example,
  `feat:` → `feature`, `fix:` → `fix`, and `docs:` → `doc`).
- Before committing or pushing, verify the target branch and review the diff
  against the intended base. Include only changes that belong to the task.
- Open ready-for-review PRs by default. Use a draft only when requested.
  Describe what changed, why, which checks passed, and which could not run.
  Merging, rewriting published history, deleting branches, releasing, and
  deploying each require authorization.

## Implementation guidelines

- Use TypeScript, native Signal K configuration and status reporting. Review the current SeaPeople OpenAPI specification before implementing API calls.
- Inspect the Noforeignland plugin and Signal K Tracks API before choosing position storage. Persist passage boundaries, account ownership and upload progress across restarts.
- Drive automatic tracking from `navigation.state`. Preserve an active passage through stale data and sailing-to-motoring transitions.
- Sync each passage in timestamp order and finish it only after its positions have been processed. Reconcile an uncertain save before retrying. Test multiple offline passages, restart during upload, and completion through the mobile app.
- Leave remote sessions intact on shutdown or reload. Require explicit action for device handover and keep credentials out of logs, fixtures and commits.
